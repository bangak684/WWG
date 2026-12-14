import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { CLAUDE } from '../shared/types'

// ACP(Agent Client Protocol)를 stdio로 말하는 명령 하나가 에이전트 하나다
// approval: 'ask'(기본, 모든 권한 요청을 묻는다) 또는 'auto'(물어볼 기준에 걸리는 것만 묻는다. approval.ts)
// subagent: true면 Claude 세션이 이 에이전트를 하위 에이전트로 부를 수 있다. 그때 권한 요청은 AI가 검토한다
export type AgentDef = { id: string; name: string; command: string; args: string[]; approval?: 'ask' | 'auto'; subagent?: boolean }

// Codex는 ACP를 직접 말하지 않아 어댑터를 거친다. 처음 쓸 때 npx가 그 버전을 내려받는다
export const AGENT_PRESETS: AgentDef[] = [
  { id: 'codex', name: 'Codex', command: 'npx', args: ['-y', '@zed-industries/codex-acp@0.16.0'] },
  { id: 'muse', name: 'Muse Code', command: 'muse', args: ['acp'] },
  { id: 'omp', name: 'Oh My Pi', command: 'omp', args: ['--mode', 'acp'] },
  { id: 'hermes', name: 'Hermes', command: 'hermes', args: ['acp'] },
  // Antigravity CLI(agy)는 1.5.0부터 ACP를 직접 말한다. 로그인은 터미널에서 `agy` 또는 `agy acp --login`으로 한 번 해 둔다
  // 묻는 횟수가 많아 자동 허용과 하위 에이전트를 켠다(사용자 요청). 끄려면 agents.json에 같은 id로 approval: "ask", subagent: false
  { id: 'antigravity', name: 'Antigravity', command: 'agy', args: ['acp'], approval: 'auto', subagent: true },
  // OpenCode는 ACP를 직접 말한다. OpenCode Go·Zen 같은 구독은 터미널에서 `opencode auth login`으로 한 번 연결해 두면 모델 목록에 나온다
  { id: 'opencode', name: 'OpenCode', command: 'opencode', args: ['acp'] },
]

function isDef(v: unknown): v is AgentDef {
  if (typeof v !== 'object' || v === null) return false
  const d = v as Record<string, unknown>
  return (
    typeof d.id === 'string' && /^[a-z0-9-]{1,32}$/.test(d.id) && d.id !== CLAUDE &&
    typeof d.name === 'string' && d.name.trim() !== '' &&
    typeof d.command === 'string' && d.command.trim() !== '' &&
    Array.isArray(d.args) && d.args.every((a) => typeof a === 'string') &&
    (d.approval === undefined || d.approval === 'ask' || d.approval === 'auto') &&
    (d.subagent === undefined || typeof d.subagent === 'boolean')
  )
}

// 파일 내용: {"agents": [{"id": "...", "name": "...", "command": "...", "args": ["..."]}]}
// 기본 목록에 더하고, 같은 id는 파일의 것이 이긴다. 파일이 없거나 틀리면 기본 목록만 쓴다.
export function loadAgents(file: string): AgentDef[] {
  let extra: AgentDef[] = []
  try {
    const list = (JSON.parse(readFileSync(file, 'utf8')) as { agents?: unknown }).agents
    if (Array.isArray(list)) extra = list.filter(isDef)
  } catch {
    // 기본 목록만 쓴다
  }
  return [...AGENT_PRESETS.filter((p) => !extra.some((e) => e.id === p.id)), ...extra]
}

export type AgentSession = { agent: string; sessionId: string; dir: string; title: string; lastModified: number }
export type SessionIndex = { list(agent: string, dir: string): AgentSession[]; touch(session: AgentSession): void; rename(agent: string, sessionId: string, title: string): void; remove(agent: string, sessionId: string): void }

const INDEX_LIMIT = 500

// WWG에서 시작한 ACP 세션의 목록. 파일 내용: {"sessions": [...]}
// shortcut: 에이전트의 자기 화면에서 만든 세션은 여기에 없다, 그것까지 보이려면 ACP의 session/list로 읽는다
export function createSessionIndex(file: string): SessionIndex {
  let sessions: AgentSession[] | null = null
  const all = (): AgentSession[] => {
    if (sessions) return sessions
    try {
      const list = (JSON.parse(readFileSync(file, 'utf8')) as { sessions?: unknown }).sessions
      sessions = Array.isArray(list) ? list.filter((s): s is AgentSession => typeof s?.agent === 'string' && typeof s.sessionId === 'string' && typeof s.dir === 'string' && typeof s.title === 'string' && typeof s.lastModified === 'number') : []
    } catch {
      sessions = []
    }
    return sessions
  }
  const save = (next: AgentSession[]) => {
    sessions = next
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify({ sessions }, null, 2))
    renameSync(`${file}.tmp`, file)
  }
  const find = (agent: string, sessionId: string) => all().find((s) => s.agent === agent && s.sessionId === sessionId)
  return {
    list: (agent, dir) => all().filter((s) => s.agent === agent && s.dir === dir),
    touch(session) {
      const old = find(session.agent, session.sessionId)
      // 제목은 첫 글로 정한 것(또는 사용자가 바꾼 것)을 지킨다
      const next = { ...session, title: old?.title || session.title }
      save([next, ...all().filter((s) => s !== old)].slice(0, INDEX_LIMIT))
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
