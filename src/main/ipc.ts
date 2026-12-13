import type { AgentChoice } from '../shared/types'
import type { ProviderStore } from './providers'
import type { SessionManager } from './sessions'
import { isAnswer, isMode } from './validate'
import { addWorkspace, removeWorkspace } from './workspaces'

export const CONFIRM_EXTERNAL = '다른 곳에서 사용 중일 수 있습니다. 계속할까요?'

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function bad(): never {
  throw new Error('잘못된 요청')
}
const str = (v: unknown): string => (typeof v === 'string' ? v : bad())

// 화면에서 온 값은 믿지 않는다. 모든 핸들러가 자료형을 먼저 검사한다.
export function registerIpc(deps: {
  handle: (channel: string, fn: (...args: unknown[]) => unknown) => void // ipcMain.handle에서 event 인자를 뗀 것
  manager: Pick<SessionManager, 'list' | 'knows' | 'open' | 'needsConfirm' | 'send' | 'interrupt' | 'answer' | 'models' | 'setModel' | 'setPermissionMode' | 'setProvider'>
  providers: Pick<ProviderStore, 'state' | 'save' | 'remove' | 'setFolder'>
  agents: AgentChoice[] // 새 세션에 고를 수 있는 에이전트. 첫 항목이 Claude
  getWorkspaces: () => string[]
  setWorkspaces: (dirs: string[]) => void
  pickFolder: () => Promise<string | null>
  confirm: (message: string) => Promise<boolean>
}): void {
  const { manager } = deps
  const on = (name: string, fn: (...args: unknown[]) => Promise<unknown>) => deps.handle(`wwg:${name}`, fn)
  const workspace = (v: unknown): string => (deps.getWorkspaces().includes(str(v)) ? (v as string) : bad())

  on('workspaces', async () => deps.getWorkspaces())
  on('addWorkspace', async () => {
    const dir = await deps.pickFolder()
    if (dir !== null) deps.setWorkspaces(addWorkspace(deps.getWorkspaces(), dir))
    return deps.getWorkspaces()
  })
  on('removeWorkspace', async (dir) => {
    deps.setWorkspaces(removeWorkspace(deps.getWorkspaces(), str(dir)))
    return deps.getWorkspaces()
  })
  on('sessions', async (dir) => manager.list(workspace(dir)))
  on('agents', async () => deps.agents)
  on('open', async (dir, sessionId, agent) => {
    const d = workspace(dir)
    if (sessionId === null) return manager.open(d, null, agent === undefined ? undefined : deps.agents.some((a) => a.id === agent) ? (agent as string) : bad())
    // Claude의 세션 id는 UUID다. 다른 에이전트의 id는 모양이 제각각이라 목록에 나온 것만 받는다
    const id = str(sessionId)
    return manager.open(d, SESSION_ID.test(id) || manager.knows(id) ? id : bad())
  })
  on('send', async (key, text) => {
    const k = str(key)
    const t = str(text)
    if (manager.needsConfirm(k) && !(await deps.confirm(CONFIRM_EXTERNAL))) return false
    await manager.send(k, t)
    return true
  })
  on('interrupt', async (key) => manager.interrupt(str(key)))
  on('answer', async (key, requestId, answer) => manager.answer(str(key), str(requestId), isAnswer(answer) ? answer : bad()))
  on('models', async (key) => manager.models(str(key)))
  on('setModel', async (key, model) => manager.setModel(str(key), str(model)))
  on('setPermissionMode', async (key, mode) => manager.setPermissionMode(str(key), isMode(mode) ? mode : bad()))
  // 키는 화면으로 다시 나가지 않는다. 상태에는 키가 있는지만 담긴다
  on('providers', async () => deps.providers.state())
  on('saveProvider', async (input) => deps.providers.save(input)) // 모양 검사는 저장소가 한다
  on('removeProvider', async (id) => deps.providers.remove(str(id)))
  on('setFolderProvider', async (dir, id) => deps.providers.setFolder(workspace(dir), str(id)))
  on('setProvider', async (key, id) => manager.setProvider(str(key), str(id)))
}
