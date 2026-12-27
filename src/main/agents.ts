import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { dirname, isAbsolute } from 'node:path'
import { cliDirectories } from './cli-inventory'
import { CLAUDE_MISSING, executablePath, findCodexExecutable, findExecutable } from './paths'
import { codexLaunch, usesCodexAdapter } from './cli-paths'
import { catalogMatch } from '../shared/agent-catalog'
import { commandText, type AgentInput, type AgentSettings } from '../shared/agents'
import { CLAUDE, type AgentChoice } from '../shared/types'
import { acpSdk } from './acp'
import { jsonRevision, saveJson } from './json-file'
import { CliMaintenance, selectedClis, type CliOptions } from './cli-maintenance'
import type { SessionManager } from './sessions'

// ACP(Agent Client Protocol)를 stdio로 말하는 명령 하나가 에이전트 하나다
// approval: 'ask'(기본, 모든 권한 요청을 묻는다) 또는 'auto'(물어볼 기준에 걸리는 것만 묻는다. approval.ts)
// subagent: true면 Claude 세션이 이 에이전트를 하위 에이전트로 부를 수 있다. 그때 권한 요청은 AI가 검토한다
export type AgentDef = { id: string; name: string; command: string; args: string[]; login?: string; approval?: 'ask' | 'auto'; subagent?: boolean }

export const AGENT_PRESETS: AgentDef[] = [
  // Claude SDK에는 이 Mac에 설치된 CLI의 절대 경로를 전달한다.
  { id: CLAUDE, name: 'Claude', command: 'claude', args: [], login: 'claude' },
  // 이전 어댑터는 Codex 설정의 [agents] 아래 enabled 값을 읽지 못해 후속 패키지를 쓴다
  { id: 'codex', name: 'Codex', command: 'npx', args: ['-y', '@agentclientprotocol/codex-acp@2.15.0'], login: 'codex login' },
  { id: 'muse', name: 'Muse Code', command: 'muse', args: ['acp'] },
  { id: 'omp', name: 'Oh My Pi', command: 'omp', args: ['--mode', 'acp'] },
  { id: 'hermes', name: 'Hermes', command: 'hermes', args: ['acp'] },
  // Antigravity CLI(agy)는 1.5.0부터 ACP를 직접 말한다. 로그인은 터미널에서 `agy` 또는 `agy acp --login`으로 한 번 해 둔다
  // 묻는 횟수가 많아 자동 허용과 하위 에이전트를 켠다(사용자 요청). 끄려면 agents.json에 같은 id로 approval: "ask", subagent: false
  { id: 'antigravity', name: 'Antigravity', command: 'agy', args: ['acp'], login: 'agy acp --login', approval: 'auto', subagent: true },
  // OpenCode는 ACP를 직접 말한다. OpenCode Go·Zen 같은 구독은 터미널에서 `opencode auth login`으로 한 번 연결해 두면 모델 목록에 나온다
  { id: 'opencode', name: 'OpenCode', command: 'opencode', args: ['acp'], login: 'opencode auth login' },
  { id: 'deepseek', name: 'DeepSeek Harness', command: 'dsh', args: ['acp'] },
  { id: 'copilot', name: 'GitHub Copilot', command: 'copilot', args: ['--acp', '--stdio'], login: 'copilot login' },
  // Pi의 RPC 모드는 ACP가 아니다. pi-acp는 자체 Pi를 포함하며 Pi 계정 설정을 공유한다.
  { id: 'pi', name: 'Pi', command: 'pi-acp', args: [], login: 'pi' },
]

function isDef(v: unknown): v is AgentDef {
  if (typeof v !== 'object' || v === null) return false
  const d = v as Record<string, unknown>
  return (
    typeof d.id === 'string' && /^[a-z0-9-]{1,32}$/.test(d.id) &&
    typeof d.name === 'string' && d.name.trim() !== '' &&
    typeof d.command === 'string' && d.command.trim() !== '' &&
    Array.isArray(d.args) && d.args.every((a) => typeof a === 'string') &&
    (d.approval === undefined || d.approval === 'ask' || d.approval === 'auto') &&
    (d.subagent === undefined || typeof d.subagent === 'boolean')
  )
}

// 파일 내용: {"agents": [{"id": "...", "name": "...", "command": "...", "args": ["..."]}]}
// 기본 목록에 더하고, 같은 id는 파일의 것이 이긴다. 파일이 없거나 틀리면 기본 목록만 쓴다.
type AgentFile = { agents: unknown[]; hidden?: string[]; enabled?: Record<string, boolean> }

function readAgents(file: string, writing = false): AgentFile {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(data?.agents)) return data
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { agents: [] }
  }
  if (writing) throw new Error('하네스 설정을 읽을 수 없어 원본을 유지했습니다. 설정 파일을 확인하세요.')
  return { agents: [] }
}

function mergeAgents(data: AgentFile): AgentDef[] {
  const extra = data.agents.filter(isDef)
  return [...AGENT_PRESETS.filter((p) => !extra.some((e) => e.id === p.id)), ...extra]
}

export function loadAgents(file: string): AgentDef[] {
  return mergeAgents(readAgents(file))
}

function bad(): never {
  throw new Error('잘못된 요청')
}

function parseInput(value: unknown): AgentInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad()
  const { id, name, command, args } = value as AgentInput
  const line = (s: unknown, max: number) => typeof s === 'string' && s.length <= max && !/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(s)
  if ((id !== undefined && typeof id !== 'string') || !line(name, 60) || !name.trim() ||
    !line(command, 200) || !command.trim() || !Array.isArray(args) || args.length > 32 ||
    ![...args].every((arg) => line(arg, 500))) bad()
  return { id, name, command, args: [...args] }
}

const preset = (id: string) => AGENT_PRESETS.find((a) => a.id === id)
type AgentSessions = Pick<SessionManager, 'busyAgent' | 'agentChanged'>

export function createAgentStore(file: string, path: string, index: SessionIndex, options?: CliOptions & { launch?: import('./coral').CoralLaunch }) {
  let data = readAgents(file)
  let all = mergeAgents(data)
  const hidden = (id: string) => Array.isArray(data.hidden) && !!preset(id) && data.hidden.includes(id)
  const build = () => Object.fromEntries(all.filter((a) => a.id !== CLAUDE && !hidden(a.id)).map((def) => [def.id, acpSdk(def, index, undefined, false, options?.launch)]))
  let sdks = build()
  const { dirs, searchDirs } = cliDirectories(path, options?.roots)
  const resolveCommand = (command: string) => executablePath(command, command === 'claude' ? searchDirs : dirs)
  const claudePath = () => resolveCommand(all.find(a => a.id === CLAUDE)!.command)
  // 실행기가 별도로 Codex를 시작하는 구성은 두 실행 파일을 찾을 수 있을 때만 기본으로 켠다.
  const installed = (def: AgentDef) => {
    const file = findExecutable(def.command, def.command === 'claude' ? searchDirs : dirs)
    if (!file || file.muse === null) return false
    return !usesCodexAdapter(file, def.args) || !!findCodexExecutable({ PATH:path, CODEX_PATH:options?.env?.CODEX_PATH })
  }
  const scan = () => new Set(all.filter(installed).map(a => a.id))
  let found = scan()
  // Claude는 다른 CLI와 같은 스위치로 켜고 끄되, 기본값은 꺼짐이다
  const enabled = (def: AgentDef) => !hidden(def.id) && (def.id === CLAUDE
    ? found.has(def.id) && data.enabled?.[def.id] === true
    : (data.enabled?.[def.id] ?? found.has(def.id)) === true)
  const delegates = new Map<string, number>()

  function save(next: AgentFile) {
    if (!isDeepStrictEqual(readAgents(file, true), data))
      throw new Error('다른 곳에서 하네스 설정이 변경되었습니다. 앱을 다시 열어 변경 내용을 확인하세요.')
    saveJson(file, next)
    data = next
    all = mergeAgents(data)
    sdks = build()
    found = scan()
  }

  const maintenance = new CliMaintenance({
    path, defs: () => all, hidden, delegated: id => delegates.has(id),
    builtin: def => def === preset(def.id),
    connection(def, info) {
      const { id, command } = def
      const active = findExecutable(command, command === 'claude' ? searchDirs : dirs)
      if (!active || active.muse === null || info.installation === 'missing') return
      const base = preset(id)
      const cli = { id, command, login: base?.login }
      const env = options?.env
      // 같은 id로 덮어쓴 명령이나 다른 프로필에는 내장 CLI의 인증 결과를 적용하지 않는다.
      if (!env) return cli
      if (def !== base && codexLaunch(def, active)) {
        return { ...cli, authTarget:{ kind:'codex', env, dataDir:index.dataDir } }
      }
      if (def !== base || (id !== CLAUDE && id !== 'codex') || info.installation !== 'installed' || !info.path) return cli
      if (id === CLAUDE && info.path !== active.launch) return
      return { ...cli, authTarget: { kind: id, file: info.path, env, dataDir: index.dataDir } }
    },
    rescan: () => { found = scan() },
    disable(ids) {
      const enabled = { ...data.enabled }
      for (const id of ids) enabled[id] = false
      save({ ...data, enabled })
      for (const id of ids) options?.deactivate?.(id)
    },
    connect(def, command, manager) {
      if (!all.includes(def) || !isAbsolute(command) || !resolveCommand(command)) bad()
      const next = { ...def, command }
      const custom = data.agents.some(item => item === def)
      save({ ...data, agents: custom ? data.agents.map(item=>item===def ? next : item) : [...data.agents, next],
        enabled: { ...data.enabled, [def.id]:true } })
      manager.agentChanged(def.id,false,true)
    },
    change(id, hide, manager) {
      if (!preset(id)) {
        if (!hide) bad()
        removeCustom(id, manager)
        return
      }
      const next = all.filter(a => hidden(a.id) && a.id !== id).map(a => a.id)
      if (hide) next.push(id)
      const enabled = { ...data.enabled }
      if (hide) enabled[id] = false
      else delete enabled[id]
      save({ ...data, hidden: next, enabled })
      if (hide) {
        manager.agentChanged(id, true)
        options?.deactivate?.(id)
      }
    },
  }, options)
  function ensureIdle() {
    if (maintenance.running) throw new Error('CLI 관리 작업이 끝난 뒤 다시 시도하세요.')
  }
  function removeCustom(id: string, manager: AgentSessions) {
    editable(id,manager)
    const enabled = { ...data.enabled }
    delete enabled[id]
    save({ ...data, enabled, agents: data.agents.filter((a) => !isDef(a) || a.id !== id) })
    manager.agentChanged(id, true)
    options?.deactivate?.(id)
  }

  function editable(id: string, manager: AgentSessions) {
    const def = all.find((a) => a.id === id)
    if (!def || preset(id)) bad()
    if (manager.busyAgent(id) || delegates.has(id) || options?.externalBusy?.(id)) throw new Error('이 CLI에서 실행 중인 세션이 있어 고치거나 지울 수 없습니다. 먼저 중단하거나 끝나기를 기다리세요.')
    return def
  }

  return {
    maintenance,
    claudePath,
    get all() { return all.filter(a => !hidden(a.id)) },
    get sdks() { return sdks },
    get enabled() { return all.filter((a) => a.id !== CLAUDE && enabled(a)) },
    get choices(): AgentChoice[] {
      return all.filter(enabled).map(({ id, name, approval, subagent }) =>
        ({ id, subagent, name: approval === 'auto' ? name + ' · 자동 허용' : name }))
    },
    settings(): AgentSettings[] {
      found = scan()
      return all.filter((def) => !hidden(def.id)).map((def) => {
        const { id, name, command, args } = def
        const base = preset(id)
        return { id, name, command, args, preset: !!base, login: base?.login, installed: found.has(id), enabled: enabled(def) }
      })
    },
    setEnabled(id: unknown, value: unknown) {
      ensureIdle()
      if (typeof value !== 'boolean') bad()
      const batch = Array.isArray(id)
      const chosen = selectedClis(all.filter(def => !hidden(def.id)), batch ? id : [id])
      const next = { ...data.enabled }
      for (const def of chosen) {
        if (value && (batch || def.id === CLAUDE) && !installed(def)) {
          throw new Error(def.id === CLAUDE ? CLAUDE_MISSING : def.name + ' 실행 파일을 찾지 못했습니다. 설치 상태를 새로고침하세요.')
        }
        next[def.id] = value
      }
      save({ ...data, enabled: next })
    },
    async save(value: unknown, ask: (message: string, yes: string) => Promise<boolean>, manager: AgentSessions) {
      ensureIdle()
      const input = parseInput(value)
      const old = input.id === undefined ? undefined : editable(input.id, manager)
      const spec = catalogMatch(input)
      const viaRunner = spec?.runner && input.command.split('/').at(-1) === spec.runner.command
      const notice = viaRunner ? '\n\n연결 확인이나 모델 조회 때 이 버전의 패키지를 내려받아 실행할 수 있습니다.' : ''
      if (!await ask(`${input.name}을(를) 저장할까요?\n이 CLI를 쓸 때 다음 명령이 실행됩니다.\n\n${commandText(input)}${notice}`, '저장')) return false
      // 확인 창이 떠 있는 동안 세션이 시작되거나 같은 항목이 바뀔 수 있다.
      ensureIdle()
      if (old && editable(old.id, manager) !== old) bad()
      let id = old?.id
      if (!id && spec && !spec.preset && !all.some(a => a.id === spec.id)) {
        id = spec.id
      }
      if (!id) {
        do { id = randomUUID().replaceAll('-', '') } while (all.some((a) => a.id === id) || id === CLAUDE)
      }
      const def: AgentDef = { ...input, id, approval: 'ask' }
      if (old?.subagent !== undefined) def.subagent = old.subagent
      save({ ...data, agents: old ? data.agents.map((a) => a === old ? def : a) : [...data.agents, def] })
      if (old) manager.agentChanged(id, false)
      return true
    },
    remove(id: string, manager: AgentSessions) {
      ensureIdle()
      removeCustom(id,manager)
    },
    // 이미 열린 Claude 세션에 남아 있는 도구도 실행 직전에 현재 명령과 쓰기 선택을 확인한다.
    beginDelegate(def: AgentDef) {
      if (!all.includes(def) || !enabled(def) || maintenance.holds(def.id)) throw new Error('사용 CLI가 바뀌었거나 꺼져 있습니다.')
      delegates.set(def.id, (delegates.get(def.id) ?? 0) + 1)
      return () => {
        const count = delegates.get(def.id)! - 1
        if (count) delegates.set(def.id, count)
        else delegates.delete(def.id)
      }
    },
  }
}

export type AgentStore = ReturnType<typeof createAgentStore>

export type AgentSession = { subagent?: boolean; codexLocal?: true; agent: string; sessionId: string; dir: string; title: string; lastModified: number }
export type SessionIndex = {
  readonly dataDir: string
  list(agent: string, dir: string): AgentSession[]
  touch(session: AgentSession): void
  rename(agent: string, sessionId: string, title: string): void
  remove(agent: string, sessionId: string): void
}

const INDEX_LIMIT = 500

// WWG에서 시작한 ACP 세션의 목록. 파일 내용: {"sessions": [...]}
// shortcut: 에이전트의 자기 화면에서 만든 세션은 여기에 없다, 그것까지 보이려면 ACP의 session/list로 읽는다
export function createSessionIndex(file: string): SessionIndex & { registered(): AgentSession[] } {
  let sessions: AgentSession[] = []
  let revision: string | undefined
  const all = (): AgentSession[] => {
    try {
      const current = jsonRevision(file)
      if (revision === current) return sessions
      const list = current ? JSON.parse(readFileSync(file, 'utf8'))?.sessions : []
      if (!Array.isArray(list)) throw new Error()
      sessions = list.filter((s): s is AgentSession => typeof s?.agent === 'string' && typeof s.sessionId === 'string' && typeof s.dir === 'string' && typeof s.title === 'string' && Number.isFinite(s.lastModified))
      revision = current
    } catch {
      // 읽을 수 없는 동안 마지막 목록은 표시하되 수정하지 않고 다음 접근 때 다시 읽는다.
      revision = undefined
    }
    return sessions
  }
  const save = (next: AgentSession[]) => {
    if (revision === undefined || revision !== jsonRevision(file)) throw new Error('세션 목록을 불러올 수 없어 기존 파일을 유지했습니다.')
    saveJson(file, { sessions: next }, true)
    sessions = next
    revision = jsonRevision(file)
  }
  const find = (agent: string, sessionId: string) => all().find((s) => s.agent === agent && s.sessionId === sessionId)
  return {
    dataDir: dirname(file),
    registered: () => all().slice(),
    list: (agent, dir) => all().filter((s) => s.agent === agent && s.dir === dir),
    touch(session) {
      const old = find(session.agent, session.sessionId)
      // 제목은 첫 글로 정한 것(또는 사용자가 바꾼 것)을 지킨다
      const next = { ...session, title: old?.title || session.title,
        ...(old?.subagent === true && { subagent: true }), ...(old?.codexLocal === true && { codexLocal: true as const }) }
      // 자동 협업을 자주 해도 하위 세션이 직접 연 대화 500개의 자리를 빼앗지 않는다.
      let main = 0, children = 0
      save([next, ...all().filter((s) => s !== old)].filter(s => s.subagent ? ++children <= INDEX_LIMIT : ++main <= INDEX_LIMIT))
    },
    rename(agent, sessionId, title) {
      const old = find(agent, sessionId)
      if (!old) throw new Error('모르는 세션입니다')
      save(all().map((s) => (s === old ? { ...s, title } : s)))
    },
    // 이 목록에서만 뺀다. 그 에이전트가 자기 자리에 둔 기록은 건드리지 않는다
    remove: (agent, sessionId) => save(all().filter((s) => !(s.agent === agent && s.sessionId === sessionId))),
  }
}
