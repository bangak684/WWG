import { isCompactSettings, type CompactSettings } from '../shared/compaction'
import type { CliLimits } from '../shared/limits'
import { isModelSettings, type ModelSettings } from '../shared/models'
import { isMultiSettings, type MultiSettings } from '../shared/multi'
import { isSubagentSettings, type SubagentSettings } from '../shared/subagents'
import { CLAUDE } from '../shared/types'
import { isLook, type Look } from '../shared/themes'
import type { AgentStore } from './agents'
import type { SessionManager } from './sessions'
import { isScheduleInput, type Scheduler } from './schedules'
import { mergeWorktree, pushWorktree, removeWorktree, type Git, type WorktreeStore } from './worktrees'

export const BUSY_WORKTREE = '이 워크트리에서 도는 세션이 있습니다. 먼저 중단하거나 답한 뒤에 다시 시도하세요.'

function bad(): never {
  throw new Error('잘못된 요청')
}
const str = (v: unknown): string => (typeof v === 'string' ? v : bad())

// 워크트리 정리·합치기, 되돌리기·갈라내기, 세션 이름 바꾸기·보관·삭제, 자동 압축·여러 세션·모양 설정, 예약 실행의 채널. 화면에서 온 값은 믿지 않는다
export function registerLaterIpc(deps: {
  handle: (channel: string, fn: (...args: unknown[]) => unknown) => void
  manager: Pick<SessionManager, 'cliModels' | 'busyAgent' | 'agentChanged' | 'worktreeOf' | 'busyIn' | 'dropWorktree' | 'rewind' | 'fork' | 'rename' | 'archive' | 'archived' | 'restore' | 'remove'>
  worktrees: Pick<WorktreeStore, 'find' | 'remove'>
  scheduler: Pick<Scheduler, 'all' | 'add' | 'remove' | 'setEnabled' | 'runNow'>
  agents: AgentStore
  getWorkspaces: () => string[]
  git: Git
  confirm: (message: string) => Promise<boolean>
  ask: (message: string, yes: string) => Promise<boolean>
  compact: { get: () => CompactSettings; set: (settings: CompactSettings) => void }
  hasProvider: (id: string) => boolean
  models: { get: () => ModelSettings; set: (settings: ModelSettings) => void }
  multi: { get: () => MultiSettings; set: (settings: MultiSettings) => void }
  subagents: { get: () => SubagentSettings; set: (settings: SubagentSettings) => void }
  setLook: (look: Look) => void // 저장하고 창과 시스템 대화 상자의 밝기를 맞춘다
  limits: (force: boolean) => Promise<CliLimits[]> // CLI별 구독 한도. force면 기억해 둔 것을 버리고 새로 읽는다
  setBadge: (count: number) => void // Dock 아이콘의 숫자. 0이면 지운다
  openPath: (dir: string) => Promise<string> // Finder에서 연다. 실패하면 까닭, 되면 빈 글
}): void {
  const on = (name: string, fn: (...args: unknown[]) => Promise<unknown>) => deps.handle(`wwg:${name}`, fn)

  // WWG가 만든 워크트리만, 그 안에서 도는 세션이 없을 때만 건드린다
  const idle = (key: unknown) => {
    const ref = deps.manager.worktreeOf(str(key)) ?? bad()
    const rec = deps.worktrees.find(ref.path) ?? bad()
    if (deps.manager.busyIn(rec.path)) throw new Error(BUSY_WORKTREE)
    return rec
  }

  on('removeWorktree', async (key) => {
    const rec = idle(key)
    const result = await removeWorktree(rec, { git: deps.git, confirm: deps.confirm, beforeRemove: () => deps.manager.dropWorktree(rec.path) })
    if (result !== null) deps.worktrees.remove(rec.path)
    return result
  })
  on('mergeWorktree', async (key) => mergeWorktree(idle(key), { git: deps.git, ask: deps.ask }))
  on('pushWorktree', async (key) => pushWorktree(idle(key), { git: deps.git, ask: deps.ask }))

  // 글이 그 세션의 사용자 글인지는 manager가 확인한다
  on('rewindFiles', async (key, entryId) => deps.manager.rewind(str(key), str(entryId), (message, more) => deps.ask(message, more ? '다음 목록' : '되돌리기')))
  on('fork', async (key, entryId, mode) => mode === undefined ? deps.manager.fork(str(key), str(entryId))
    : mode === 'aside' ? deps.manager.fork(str(key), str(entryId), mode) : bad())

  // 세션 이름 바꾸기·보관·영구 삭제. 목록에서 본 세션인지는 manager가 확인한다
  on('renameSession', async (sessionId, title) => deps.manager.rename(str(sessionId), str(title)))
  on('archiveSession', async (sessionId) => deps.manager.archive(str(sessionId)))
  on('archived', async () => deps.manager.archived())
  on('restoreSession', async (sessionId) => {
    deps.manager.restore(str(sessionId))
    return deps.manager.archived()
  })
  on('deleteSession', async (sessionId) => deps.manager.remove(str(sessionId), (message) => deps.ask(message, '영구 삭제')))

  // 등록한 폴더만 Finder에서 연다
  on('openWorkspace', async (dir) => {
    const d = str(dir)
    if (!deps.getWorkspaces().includes(d)) bad()
    const problem = await deps.openPath(d)
    if (problem) throw new Error(problem)
  })

  on('compactSettings', async () => deps.compact.get())
  on('setCompactSettings', async (settings) => {
    if (!isCompactSettings(settings)) bad()
    deps.compact.set({ maxTokens: settings.maxTokens, idleMinutes: settings.idleMinutes })
    return deps.compact.get()
  })

  on('limits', async (force) => deps.limits(force === true))

  on('setBadge', async (count) => {
    if (!Number.isInteger(count) || (count as number) < 0 || (count as number) > 999) bad()
    deps.setBadge(count as number)
  })

  on('cliInventory', async (search) => deps.agents.maintenance.inventory(deps.manager, search))
  on('revealCli', async (id) => deps.agents.maintenance.reveal(str(id)))
  on('cliActivity', async () => deps.agents.maintenance.activity(deps.manager))
  on('manageCli', async (action, id) => deps.agents.maintenance.manage(action, id, deps.ask, deps.manager))
  on('agentSettings', async () => deps.agents.settings())
  on('setAgentEnabled', async (id, enabled) => deps.agents.setEnabled(id, enabled))
  on('saveAgent', async (input) => deps.agents.save(input, deps.ask, deps.manager))
  on('removeAgent', async (id) => deps.agents.remove(str(id), deps.manager))

  const registered = (id: string) => deps.agents.all.some((a) => a.id === id)
  const knownCli = (cli: string) => cli.startsWith(`${CLAUDE}:`)
    ? deps.hasProvider(cli.slice(CLAUDE.length + 1))
    : registered(cli)
  on('cliModels', async (cli, force) => {
    if (typeof cli !== 'string' || !knownCli(cli) || typeof force !== 'boolean') bad()
    return deps.manager.cliModels(cli, force)
  })
  // 연결을 지운 뒤에도 다른 CLI의 설정은 그대로 쓸 수 있어야 한다.
  const modelSettings = (): ModelSettings => ({
    hidden: Object.fromEntries(Object.entries(deps.models.get().hidden).filter(([cli]) => knownCli(cli))),
  })
  on('modelSettings', async () => modelSettings())
  on('setModelSettings', async (s) => {
    if (!isModelSettings(s) || !Object.keys(s.hidden).every(knownCli)) bad()
    // 화면은 꺼 둔 CLI를 선택지와 저장 요청에서 모두 뺀다.
    const visible = new Set(deps.agents.choices.map((a) => a.id))
    const kept = Object.entries(deps.models.get().hidden).filter(([id]) => registered(id) && !visible.has(id))
    const next = { hidden: Object.fromEntries([...kept, ...Object.entries(s.hidden)].filter(([, values]) => values.length)) }
    deps.models.set(next)
    return next
  })

  on('multiSettings', async () => deps.multi.get())
  on('setMultiSettings', async (s) => {
    if (!isMultiSettings(s)) bad()
    deps.multi.set({ ...(s.sleepMode && { sleepMode: s.sleepMode }), notify: s.notify, groups: s.groups, worktree: s.worktree, archiveDays: s.archiveDays })
    return deps.multi.get()
  })

  const pickSubagents = (s: SubagentSettings): SubagentSettings => {
    const agents = Object.fromEntries(Object.entries(s.agents)
      .filter(([id]) => registered(id))
      .map(([id, { enabled, role, model }]) => [id, { enabled, role, model }]))
    return { mode: s.mode, limit: s.limit, agents }
  }
  on('subagentSettings', async () => pickSubagents(deps.subagents.get()))
  on('setSubagentSettings', async (s) => {
    if (!isSubagentSettings(s)) bad()
    const next = pickSubagents(s)
    deps.subagents.set(next)
    return next
  })

  on('setLook', async (look) => {
    if (!isLook(look)) bad()
    const next = { theme: look.theme, mode: look.mode }
    deps.setLook(next)
    return next
  })

  on('schedules', async () => deps.scheduler.all())
  on('addSchedule', async (input) => {
    if (!isScheduleInput(input, deps.agents.choices.map((a) => a.id)) || !deps.getWorkspaces().includes(input.workspace)) bad()
    return deps.scheduler.add(input)
  })
  on('removeSchedule', async (id) => deps.scheduler.remove(str(id)))
  on('setScheduleEnabled', async (id, enabled) => deps.scheduler.setEnabled(str(id), typeof enabled === 'boolean' ? enabled : bad()))
  on('runScheduleNow', async (id) => deps.scheduler.runNow(str(id)))
}
