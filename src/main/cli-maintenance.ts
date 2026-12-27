import { commandText } from '../shared/agents'
import { freshCliCheck, type CliAction, type CliActivity, type CliCheck, type CliInventory, type CliResult } from '../shared/cli'
import { LOGIN_PROVIDER } from '../shared/providers'
import { CLAUDE } from '../shared/types'
import type { AgentDef } from './agents'
import { CliScanner, type Examined, type ScanRoots } from './cli-inventory'
import { install, installedVersion, runInstaller, UpdateError, verifyVersions, type InstallerRun } from './cli-installer'
import { checkConnection } from './cli-connection'
import { authKey, checkAuth, prepareAuth, type AuthTarget } from './cli-auth'
import type { SessionManager } from './sessions'

type Manager = Pick<SessionManager, 'busyAgent' | 'agentChanged'> & Partial<Pick<SessionManager, 'invalidateModels'>>
type CheckManager = Manager & Pick<SessionManager, 'cliModels'>
type Ask = (text: string, yes: string) => Promise<boolean>
export type CliOptions = {
  env?: NodeJS.ProcessEnv
  externalBusy?: (id: string) => boolean
  deactivate?: (id: string) => void
  roots?: ScanRoots
  run?: InstallerRun
  trash?: (path: string) => Promise<void>
  reveal?: (path: string) => void
}
type Context = {
  path: string
  defs(): AgentDef[]
  hidden(id: string): boolean
  builtin(def: AgentDef): boolean
  connection(def: AgentDef, info: Examined['info']): (Pick<AgentDef, 'id' | 'command' | 'login'> & { authTarget?: AuthTarget }) | undefined
  delegated(id: string): boolean
  connect(def: AgentDef, command: string, manager: Manager): void
  change(id: string, hidden: boolean, manager: Manager): void
  disable(ids: string[]): void
  rescan(): void
}
type Row = Examined & { def: AgentDef }
const actions: CliAction[] = ['connect','update', 'updateAll', 'updateSelected', 'checkSelected', 'uninstall', 'trash', 'hide', 'restore']
const invalid = () => new Error('잘못된 요청')
// 요청한 ID를 모두 검증한 뒤에만 처리한다. 경로와 명령은 저장된 정의에서 읽는다.
export function selectedClis(defs: AgentDef[], ids: unknown): AgentDef[] {
  if (!Array.isArray(ids) || !ids.length || ids.length > defs.length) throw invalid()
  const byId = new Map<string, AgentDef | null>()
  for (const def of defs) byId.set(def.id, byId.has(def.id) ? null : def)
  const result: AgentDef[] = []
  for (const id of ids) {
    const def = byId.get(id)
    if (!def) throw invalid()
    result.push(def)
    byId.delete(id)
  }
  return result
}
const actionBusy = '이 CLI를 사용 중인 작업이 있어 건너뛰었습니다. 작업이 끝나면 다시 시도하세요.'
const changed = '확인 중에 설치 위치나 설정이 바뀌었습니다. 새로고침 후 다시 시도하세요.'
function detail(row: Row, uninstall: boolean) {
  const { def, info } = row
  const label = [def.name, info.version, info.source, info.package].filter(Boolean).join(' · ')
  const path = info.path ?? def.command
  if (uninstall) return label + '\n' + path
  // 독립 설치본은 명령에 실행 파일의 전체 경로가 이미 보인다.
  return [label, row.installer?.file === path ? undefined : path, info.updateCommand].filter(Boolean).join('\n')
}
const failure = (error: unknown) => error instanceof UpdateError ? error.message : '작업을 마치지 못했습니다. 설치 상태와 연결을 확인하세요.'

export class CliMaintenance {
  private status: CliActivity = { total: 0, results: [] }
  private checkReportAt?: number
  private locked = new Set<string>()
  private connections = new Map<AgentDef, { key: string; home?: string; validUntil?: number; result: CliCheck; report: CliResult; manager: Manager }>()
  private checks?: AbortController
  private checking?: { id: string; invalidated: boolean }
  constructor(private ctx: Context, private options: CliOptions = {}) {}
  private scanner() { return new CliScanner(this.ctx.path, this.options.roots, this.options.env?.CODEX_PATH) }
  private async resolveConnection(scanner: CliScanner, def: AgentDef,
    options: { info?: Examined['info']; home?: string; prepare?: boolean; signal?: AbortSignal }) {
    const current = options.info ?? (await scanner.inspect(def, false)).info
    const cli = this.ctx.connection(def, current)
    if (!cli) return
    const key = await scanner.connectionKey(def, current)
    if (!key || options.signal?.aborted) return
    const profile = options.prepare ? prepareAuth(cli.authTarget) : null
    const home = profile?.home ?? options.home
    const identity = cli.authTarget ? JSON.stringify([key, await authKey(cli.authTarget, home)]) : key
    return { cli, info: current, key: identity, profile, home }
  }
  private forget(def: AgentDef, manager?: Manager, keepReport = false) {
    const saved = this.connections.get(def)
    this.connections.delete(def)
    if (saved && !keepReport) {
      const results = this.status.results
      const i = results.indexOf(saved.report)
      if (i >= 0) {
        // 진행 중인 일괄 확인에서는 이미 처리한 항목의 자리와 개수를 보존한다.
        if (this.status.action === 'checkSelected') results[i] = { id:def.id, name:def.name, state:'skipped', message:changed }
        else results.splice(i, 1)
      }
    }
    manager ??= saved?.manager
    manager?.invalidateModels?.(def.id)
    if (def.id === CLAUDE) manager?.invalidateModels?.(CLAUDE + ':' + LOGIN_PROVIDER)
  }
  invalidate(id: string, manager: Manager) {
    if (this.checking?.id === id) this.checking.invalidated = true
    const def = this.ctx.defs().find(d => d.id === id)
    if (def) this.forget(def, manager)
    else manager.invalidateModels?.(id)
  }
  private expire(manager?: Manager) {
    const now = Date.now()
    // 행은 항목별 확인 시각에 만료한다. 일괄 진행 기록은 마지막 항목까지 끝난 시점부터 보존한다.
    if (this.checkReportAt !== undefined && !freshCliCheck(this.checkReportAt, now)) {
      this.status.results = []
      this.checkReportAt = undefined
    }
    const defs = this.ctx.defs()
    for (const [def, { result, validUntil }] of this.connections) {
      if (!defs.includes(def) || this.ctx.hidden(def.id) || (validUntil !== undefined && now >= validUntil)) this.forget(def, manager)
      else if (!freshCliCheck(result.checkedAt, now)) this.forget(def, manager, true)
    }
  }
  // 종료 시 현재 모델 조회는 SessionManager가 닫는다. 이쪽에서는 인증 명령과 이후 항목을 멈춘다.
  cancelChecks() { this.checks?.abort() }
  get running() { return !!this.status.action }
  holds(id: string) { return this.locked.has(id) }
  activity(manager?: Manager): CliActivity {
    this.expire(manager)
    const status: CliActivity = { ...this.status, results: [...this.status.results] }
    // 화면이 열려 있는 동안 디스크 탐색과 CLI 실행 없이 작업 상태만 갱신한다.
    if (manager) status.busyIds = this.ctx.defs().filter(d => !this.ctx.hidden(d.id) && this.inUse(d.id, manager)).map(d => d.id)
    return status
  }
  private inUse(id: string, manager: Manager) {
    return manager.busyAgent(id) || this.ctx.delegated(id) || !!this.options.externalBusy?.(id)
  }
  private async read(scanner: CliScanner, defs: AgentDef[], probe = false) {
    return Promise.all(defs.map(async def => ({ def, ...await scanner.inspect(def, probe && this.ctx.builtin(def)) })))
  }
  async reveal(id: string) {
    const def = this.ctx.defs().find(d=>d.id===id && !this.ctx.hidden(id))
    if (!def || !this.options.reveal) throw invalid()
    const {info} = await this.scanner().inspect(def)
    if (!info.path) throw new Error('실행 파일이 없습니다. 설치 경로를 다시 확인하세요.')
    this.options.reveal(info.path)
  }
  async inventory(manager: Manager, search?: unknown): Promise<CliInventory> {
    const query = search === undefined ? '' : search
    if (typeof query !== 'string' || query.length > 80 || /[\p{Cc}\u2028\u2029]/u.test(query)) throw invalid()
    const defs = this.ctx.defs()
    const hidden = new Set(defs.filter(d => this.ctx.hidden(d.id)).map(d => d.id))
    const scanner = this.scanner()
    const visible = defs.filter(d => !hidden.has(d.id))
    const [rows, candidates, providers] = await Promise.all([
      this.read(scanner, visible, search === undefined), scanner.candidates(defs, hidden, query), scanner.providers(defs, hidden),
    ])
    this.expire(manager)
    const verified = await Promise.all(rows.map(async ({ def, info }) => {
      const saved = this.connections.get(def)
      const key = saved && (await this.resolveConnection(scanner, def, { info, home: saved.home }))?.key
      if (saved && this.connections.get(def) === saved && saved.key !== key) this.forget(def, manager)
      return { def, info, saved }
    }))
    // 다른 행의 파일을 확인하는 동안 만료·교체된 결과를 같은 화면에 섞지 않는다.
    const activity = this.activity()
    const installed = verified.map(({ def, info, saved }) => {
      const connection = saved && this.connections.get(def) === saved ? saved.result : undefined
      return { ...info, ...(connection && { connection }), busy: this.inUse(info.id, manager) }
    })
    return { installed, candidates, providers, activity }
  }
  private result(row: Row, state: CliResult['state'], message: string) {
    this.status.results.push({ id: row.def.id, name: row.def.name, state, message })
  }

  private async check(def: AgentDef, manager: CheckManager, signal: AbortSignal): Promise<CliResult> {
    const { id, name } = def
    const skip = (message: string): CliResult => ({ id, name, state: 'skipped', message })
    if (this.inUse(id, manager)) return skip(actionBusy)
    this.checking = { id, invalidated: false }
    const invalidated = () => signal.aborted || this.checking?.invalidated || !this.ctx.defs().includes(def) || this.ctx.hidden(id)
    const connection = await this.resolveConnection(this.scanner(), def, { prepare: true, signal })
    if (!connection) {
      this.forget(def, manager)
      return skip('실행 파일을 찾지 못했습니다.')
    }
    const { cli, key, info, profile, home } = connection
    const stale = async (info?: Examined['info']) => key !== (await this.resolveConnection(this.scanner(), def, { info, home }))?.key
    const discard = () => {
      this.forget(def, manager)
      return skip(changed)
    }
    if (invalidated()) return discard()
    if (this.inUse(id, manager)) return skip(actionBusy)
    // 응답에 만료 시각이 있으면 내부에서만 사용하고 IPC로는 인증 판정만 넘긴다.
    const { validUntil, ...auth } = await checkAuth(cli.authTarget, profile, signal)
    // 인증과 모델 조회 사이에는 버전 명령을 다시 실행하지 않고 경로와 프로필만 재확인한다.
    if (signal.aborted || (cli.authTarget && await stale(info)) || invalidated()) return discard()
    if (this.inUse(id, manager)) return skip(actionBusy)
    const result = await checkConnection(cli, (id, force) => manager.cliModels(id, force), auth)
    // 응답 대기 중 교체된 실행 파일이나 계정에 다른 설치본의 결과를 붙이지 않는다.
    if (signal.aborted || await stale() || invalidated()) return discard()
    if (validUntil !== undefined && result.auth === 'authenticated' && Date.now() >= validUntil) {
      this.forget(def,manager)
      return skip('확인 중에 인증이 만료되었습니다. 다시 확인하세요.')
    }
    if (result.state !== 'connected') this.forget(def, manager)
    else if (id === CLAUDE) manager.invalidateModels?.(CLAUDE + ':' + LOGIN_PROVIDER)
    const report = { id, name, ...result }
    this.connections.set(def, { key, home, validUntil:result.auth === 'authenticated' ? validUntil : undefined,
      result: { ...result, checkedAt: Date.now() }, report, manager })
    return report
  }

  async manage(op: unknown, id: unknown, ask: Ask, manager: CheckManager): Promise<CliActivity> {
    if (!actions.includes(op as CliAction)) throw invalid()
    if (this.running) throw new Error('다른 CLI 관리 작업이 진행 중입니다.')
    const action = op as CliAction
    const defs = this.ctx.defs()
    const available = defs.filter(d => this.ctx.hidden(d.id) === (action === 'restore'))
    const batch = action === 'updateSelected' || action === 'checkSelected'
    if (action === 'updateAll' ? id !== undefined : !batch && typeof id !== 'string') throw invalid()
    const chosen = action === 'updateAll' ? available : selectedClis(available, batch ? id : [id])
    this.status = { action, total: chosen.length, results: [] }
    this.checkReportAt = undefined
    try {
      if (action === 'checkSelected') {
        this.checks = new AbortController()
        const { signal } = this.checks
        // 한 번에 하나씩 실행한다. 앞선 연결을 기다리는 동안 다른 작업이 시작될 수 있다.
        for (const def of chosen) {
          const { id, name } = def
          this.status.currentId = id
          this.status.current = name
          this.status.phase = '연결 확인 중'
          const report = !signal.aborted && await this.check(def, manager, signal)
          this.status.results.push(report && !signal.aborted ? report :
            { id, name, state:'canceled', message:'연결 확인을 취소했습니다.' })
        }
      } else {
        await this.maintain(action, defs, chosen, ask, manager)
      }
    } finally {
      this.checks = undefined
      this.checking = undefined
      this.locked.clear()
      if (action === 'checkSelected') this.checkReportAt = Date.now()
      this.status.action = undefined
      this.status.current = undefined
      this.status.currentId = undefined
      this.status.phase = undefined
      this.ctx.rescan()
    }
    return this.activity(manager)
  }

  private async maintain(action: Exclude<CliAction, 'checkSelected'>, defs: AgentDef[], chosen: AgentDef[], ask: Ask, manager: Manager) {
    const rows = await this.read(this.scanner(), defs)
    const byDef = new Map(rows.map(row => [row.def, row]))
    const targets = chosen.map(def => byDef.get(def)!)
    if (action === 'connect') {
      const row = targets[0]
      const {def} = row
      const alt = await this.scanner().alternative(def)
      if (!alt || this.inUse(def.id,manager)) this.result(row,'skipped',alt ? actionBusy : changed)
      else {
        const label = commandText({command:alt.path,args:def.args})
        const ok = await ask('기존 ' + def.name + '에 찾은 경로를 연결할까요?\n\n' + label + (def.approval === 'auto' ? '\n\n이 CLI는 자동 허용 설정을 사용합니다.' : ''), '연결')
        if (!ok) this.result(row,'canceled','연결하지 않았습니다.')
        else if ((await this.scanner().alternative(def))?.fingerprint !== alt.fingerprint || this.inUse(def.id,manager)) this.result(row,'skipped',changed)
        else {
          this.connections.delete(def)
          this.ctx.connect(def,alt.path,manager)
          this.result(row,'restored','기존 항목에 설치 위치를 연결했습니다.')
        }
      }
    } else if (action === 'restore' || action === 'hide') {
      const row = targets[0]
      const hidden = action === 'hide'
      if (this.inUse(row.def.id, manager)) this.result(row,'skipped',actionBusy)
      else if (hidden && !await ask('WWG 목록에서 ‘' + row.def.name + '’ 항목을 제거할까요?\n\nMac의 프로그램과 대화 기록을 유지하고 연결된 예약만 끕니다. 기본 항목은 ‘하네스 추가’에서 다시 표시할 수 있습니다.', '목록에서 제거')) {
        this.result(row,'canceled','목록을 그대로 두었습니다.')
      } else if (!this.ctx.defs().includes(row.def) || this.inUse(row.def.id,manager)) this.result(row,'skipped',changed)
      else {
        this.connections.delete(row.def)
        this.ctx.change(row.def.id,hidden,manager)
        this.result(row,hidden ? 'removed' : 'restored',hidden ? 'WWG 목록에서 제거했습니다.' : 'WWG 목록에 다시 추가했습니다.')
      }
    } else await this.update(targets, rows, action, ask, manager)
  }

  private async update(targets: Row[], rows: Row[], action: CliAction, ask: Ask, manager: Manager) {
    const trash = action === 'trash'
    const uninstall = action === 'uninstall' || trash
    const work: Row[] = []
    const aliases = (row: Row) => rows.filter(r => r.def === row.def || (row.actual && r.actual === row.actual))
    const busy = (row: Row) => aliases(row).some(r => this.inUse(r.def.id, manager))
    for (const row of targets) {
      if (!row.installer || (trash ? !row.info.trash || !this.options.trash : uninstall && !row.info.uninstall)) {
        this.result(row,'skipped', uninstall ? '설치 도구로 안전하게 제거할 수 없는 항목입니다.' : row.info.note ?? '직접 관리하는 항목입니다.')
      } else if (busy(row)) this.result(row,'skipped',actionBusy)
      else if (work.some(r => r.actual === row.actual)) this.result(row,'skipped','같은 설치본을 다른 항목에서 처리합니다.')
      else work.push(row)
    }
    if (!work.length) return
    const dsh = work.some(r => r.installer?.target === '@deepseek-ai/dsh')
    const prompt = [
      trash ? (work[0].info.trash === 'link' ? '실행 링크' : '실행 파일') + ' 하나를 휴지통으로 옮길까요?' : uninstall ? '이 패키지를 Mac에서 제거할까요? 다른 앱에서도 사용할 수 없게 됩니다.' : 'CLI ' + work.length + '개의 최신 버전을 확인하고 업데이트할까요?',
      work.map(row => detail(row,uninstall)).join('\n\n'),
      trash ? '해당 경로로는 다른 앱이나 터미널에서도 실행할 수 없게 됩니다. 별도 설치 폴더와 설정, 대화 기록을 유지하며 휴지통에서 되돌릴 수 있습니다.' : uninstall ? '설치 도구로 패키지만 제거하고 WWG 연결은 끕니다. 대화 기록과 사용자 설정은 직접 삭제하지 않습니다.' :
        '각 설치 도구가 새 버전을 내려받고 실행합니다. WWG 밖에서 사용 중인 CLI가 있다면 먼저 작업을 마치세요.',
      uninstall ? '연결된 예약은 기록을 남기고 실행을 끕니다.' : '',
      !trash && work.some(r => r.def.id === 'codex') ? 'Codex 본체에만 적용합니다. WWG의 ACP 어댑터 버전은 유지됩니다.' : '',
      !uninstall && work.some(r => r.installer?.kind === 'npm') ? 'npm은 최신 버전을 조회하고 필요할 때만 조회한 버전으로 고정해 설치합니다.' : '',
      !uninstall && work.find(r => r.installer?.kind === 'hermes')?.info.note,
      dsh && !uninstall ? 'DeepSeek Harness 설치 파일을 직접 수정했다면 업데이트로 덮어써질 수 있습니다. WWG의 대용량 이미지 변환은 유지됩니다.' : '',
    ].filter(Boolean).join('\n\n')
    if (!await ask(prompt,trash ? '휴지통으로 이동' : uninstall ? 'Mac에서 제거' : '업데이트')) {
      for (const row of work) this.result(row,'canceled','취소했습니다.')
      return
    }
    for (const row of work) {
      const { def, installer: plan, info } = row
      this.status.current = def.name
      this.status.currentId = def.id
      this.status.phase = undefined
      const related = aliases(row)
      const check = async () => {
        const fresh = await this.scanner().inspect(def)
        if (!this.ctx.defs().includes(def) || this.ctx.hidden(def.id) || !fresh.installer ||
          JSON.stringify(fresh.installer) !== JSON.stringify(plan) || info.path !== fresh.info.path || info.version !== fresh.info.version) throw new UpdateError(changed)
        if (busy(row)) throw new UpdateError(actionBusy)
      }
      try {
        if (busy(row)) { this.result(row,'skipped',actionBusy); continue }
        for (const alias of related) this.locked.add(alias.def.id)
        await check()
        if (trash) {
          if (!info.trash || !info.path || !this.options.trash || plan!.file !== info.path) throw new UpdateError(changed)
          try { await this.options.trash(info.path) }
          catch { throw new UpdateError('휴지통으로 옮기지 못했습니다. Finder에서 이 경로의 권한을 확인하세요.') }
        }
        const run = this.options.run ?? runInstaller
        const outcome = trash ? { state: 'removed' as const } : await install(plan!,uninstall,info.version,run,check,text => { this.status.phase = text })
        if (outcome.state === 'current') { this.result(row,'current','현재 버전을 유지했습니다. ' + info.version); continue }
        this.status.phase = uninstall ? '제거 결과 확인 중' : '업데이트 결과 확인 중'
        const after = await this.scanner().inspect(def)
        for (const alias of related) {
          this.connections.delete(alias.def)
          manager.agentChanged(alias.def.id,false,true)
        }
        if (outcome.state === 'removed') {
          if (after.actual && after.actual === row.actual) throw new UpdateError('실행 파일이 남아 있습니다. 설치 상태를 확인하세요.')
          this.ctx.disable(related.map(alias => alias.def.id))
          this.result(row,'removed',(trash ? '실행 ' + (info.trash==='link'?'링크를':'파일을') + ' 휴지통으로 옮겼습니다.' : 'Mac에서 제거했습니다.') + (after.actual ? ' 다른 경로에 설치된 사본이 남아 있습니다.' : ''))
        } else {
          if (!after.info.path) throw new UpdateError('업데이트 후 실행 파일이 보이지 않습니다. 설치 경로를 확인하세요.')
          const next = after.installer
          if (!next || after.info.path !== info.path || next.kind !== plan!.kind || next.target !== plan!.target ||
              next.prefix !== plan!.prefix || next.file !== plan!.file) {
            throw new UpdateError('업데이트 후 설치 경로나 출처가 달라졌습니다. 같은 설치본인지 확인하세요.')
          }
          const version = await installedVersion(next, after.info.version, run)
          const state = verifyVersions(outcome.before, version, outcome.expected)
          this.result(row,state, state === 'current' ? '버전 유지 · ' + version : outcome.before + ' → ' + version)
        }
      } catch (error) {
        const message = failure(error)
        if (message === actionBusy || message === changed) this.result(row,'skipped',message)
        else this.result(row,'failed',this.status.phase ? this.status.phase + ' · ' + message : message)
      } finally { this.locked.clear() }
    }
  }
}
