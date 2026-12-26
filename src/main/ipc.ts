import { chatTeams } from './team-settings'
import { revealFileLink } from './file-links'
import { importImage, imageUrl } from './image-import'
import type { ImageIssue } from '../shared/image-import'
import { ImageUploads } from './image-uploads'
import { isImages, MAX_IMAGES, MAX_IMAGE_BYTES } from '../shared/attachments'
import type { AgentChoice, FileDiff } from '../shared/types'
import type { UsageReport } from '../shared/usage'
import type { Library } from './library'
import type { ProviderStore } from './providers'
import type { SessionManager } from './sessions'
import { isAnswer, isEffort, isMode, isOpenOptions } from './validate'
import { addWorkspace, removeWorkspace } from './workspaces'

export const replaceMessage = (name: string): string => `이미 설치된 ${name}을(를) 새 폴더의 것으로 바꿀까요?`
export const CONFIRM_EXTERNAL = '다른 곳에서 사용 중일 수 있습니다. 계속할까요?'

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function bad(): never {
  throw new Error('잘못된 요청')
}
const str = (v: unknown): string => (typeof v === 'string' ? v : bad())

// 화면에서 온 값은 믿지 않는다. 모든 핸들러가 자료형을 먼저 검사한다.
export function registerIpc(deps: {
  uploads?: ImageUploads
  imageIssue?: (issue: ImageIssue) => void
  handle: (channel: string, fn: (...args: unknown[]) => unknown) => void // ipcMain.handle에서 event 인자를 뗀 것
  manager: Pick<SessionManager, 'list' | 'knows' | 'open' | 'openSubagent' | 'needsConfirm' | 'send' | 'interrupt' | 'reconnect' | 'processSample' | 'answer' | 'removeAllowRule' | 'models' | 'setModel' | 'setEffort' | 'setPermissionMode' | 'setFastMode' | 'setProvider' | 'setAgent' | 'dirOf' | 'picture'> & Partial<Pick<SessionManager, 'followup' | 'unloadWorkers'>>
  providers: Pick<ProviderStore, 'state' | 'save' | 'remove' | 'setFolder'>
  agents: AgentChoice[] // 새 세션에 고를 수 있는 에이전트. 꺼 둔 CLI는 제외
  getWorkspaces: () => string[]
  setWorkspaces: (dirs: string[]) => void
  pickFolder: () => Promise<string | null>
  confirm: (message: string) => Promise<boolean>
  library: Pick<Library, 'list' | 'peek' | 'install' | 'remove'>
  pickLibraryFolder: () => Promise<string | null>
  reveal: (path: string) => void
  readDiff: (dir: string, path: string) => Promise<FileDiff> // 경로가 변경 목록에 있는지는 readDiff가 확인한다
  usage: () => UsageReport | Promise<UsageReport>
}): void {
  const { manager, uploads = new ImageUploads() } = deps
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
  on('open', async (dir, sessionId, agent, options) => {
    const d = workspace(dir)
    if (sessionId === null) {
      const choices = deps.agents
      if (agent !== undefined && !choices.some((a) => a.id === agent)) bad()
      if (!choices.length) throw new Error('설정에서 사용할 CLI를 먼저 켜세요.')
      const ag = agent === undefined
        ? choices.some((a) => a.id === 'claude') ? undefined : (choices.find((a) => a.id === 'codex') ?? choices[0]).id
        : str(agent)
      if (!isOpenOptions(options)) bad()
      return options === undefined ? manager.open(d, null, ag) : manager.open(d, null, ag, options)
    }
    // Claude의 세션 id는 UUID다. 다른 에이전트의 id는 모양이 제각각이라 목록에 나온 것만 받는다
    const id = str(sessionId)
    if (SESSION_ID.test(id) || manager.knows(id)) return manager.open(d, id)
    // 아직 목록을 읽지 않았으면 한 번 읽고 확인한다(하위 에이전트처럼 방금 생긴 세션)
    await manager.list(d)
    return manager.open(d, manager.knows(id) ? id : bad())
  })
  on('stageImage', async (bytes) => uploads.stage(bytes))
  const ids = (list: unknown, max: number): string[] => {
    if (!Array.isArray(list) || !list.length || list.length > max || !list.every(id => typeof id === 'string' && SESSION_ID.test(id))) bad()
    return list
  }
  on('discardImages', async (tokens) => uploads.discard(ids(tokens, 6)))
  on('followup', async (key, id, action) => {
    if (!manager.followup || (action !== 'retry' && action !== 'resend' && action !== 'pause' && action !== 'resume' && action !== 'now' && action !== 'remove' && action !== 'edit')) return bad()
    return manager.followup(str(key), str(id), action)
  })
  on('send', async (key, text, images, effort, cooperation) => {
    const config = cooperation === undefined ? undefined : chatTeams.safeParse(cooperation)
    if (config && !config.success) throw new Error('자동 협업 설정을 확인하거나 단독 모드를 선택하세요.')
    const level = effort === undefined || effort === null || isEffort(effort) ? effort : bad()
    const k = str(key)
    const t = str(text)
    const submit = (pics: import('../shared/attachments').ImageInput[] = []) => {
      if (config) return manager.send(k, t, pics, false, undefined, level, config.data)
      if (level !== undefined) return manager.send(k, t, pics, false, undefined, level)
      return pics.length ? manager.send(k, t, pics) : manager.send(k, t)
    }
    if (images && typeof images === 'object' && 'tokens' in images) {
      const tokens = ids(images.tokens, MAX_IMAGES)
      const items = uploads.take(tokens)
      if (manager.needsConfirm(k) && !(await deps.confirm(CONFIRM_EXTERNAL))) return false
      await submit(items.map(({ mediaType, data }) => ({ mediaType, data: data.toString('base64') })))
      return true
    }
    if (images !== undefined && !isImages(images)) bad()
    if (manager.needsConfirm(k) && !(await deps.confirm(CONFIRM_EXTERNAL))) return false
    await submit(images)
    return true
  })
  on('interrupt', async (key) => manager.interrupt(str(key)))
  on('reconnect', async key => manager.reconnect(str(key)))
  on('unloadWorkers', async keys => {
    if (!manager.unloadWorkers || !Array.isArray(keys) || !keys.length || keys.length > 64 ||
        keys.some(k => typeof k !== 'string' || !k || k.length > 2048)) return bad()
    manager.unloadWorkers(keys)
  })
  on('processSample', async key => manager.processSample(str(key)))
  on('answer', async (key, requestId, answer) => manager.answer(str(key), str(requestId), isAnswer(answer) ? answer : bad()))
  on('removeAllowRule', async (key, ruleId) => manager.removeAllowRule(str(key), str(ruleId)))
  on('models', async (key) => manager.models(str(key)))
  on('setModel', async (key, model) => manager.setModel(str(key), str(model)))
  on('setEffort', async (key, effort) => manager.setEffort(str(key), effort === null || isEffort(effort) ? effort : bad()))
  // 스킬·플러그인. 설치는 고른 폴더를 복사하고 요약을 만든다. 실행 중인 세션은 다음 실행부터 반영된다
  on('library', async () => deps.library.list())
  on('installLibrary', async () => {
    const src = await deps.pickLibraryFolder()
    if (src === null) return null
    const { existing } = deps.library.peek(src)
    if (existing && !(await deps.confirm(replaceMessage(existing.name)))) return null
    deps.library.install(src)
    return deps.library.list()
  })
  on('removeLibrary', async (name) => {
    const n = str(name)
    if (!deps.library.list().some((i) => i.name === n)) bad()
    deps.library.remove(n)
    return deps.library.list()
  })
  on('setPermissionMode', async (key, mode) => manager.setPermissionMode(str(key), isMode(mode) ? mode : bad()))
  on('setFastMode', async (key, enabled) => {
    if (typeof enabled !== 'boolean') bad()
    return manager.setFastMode(str(key), enabled)
  })
  on('openSubagent', async (input) => {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) bad()
    const { parent, title, agent, task } = input as Record<string, unknown>
    if (typeof parent !== 'string' || typeof title !== 'string' || typeof agent !== 'string' || typeof task !== 'string') bad()
    if (!task.trim() || task.length > 32_000 || title.length > 200) bad()
    return manager.openSubagent({ parent, title, agent, task })
  })
  // 키는 화면으로 다시 나가지 않는다. 상태에는 키가 있는지만 담긴다
  on('providers', async () => deps.providers.state())
  on('saveProvider', async (input) => deps.providers.save(input)) // 모양 검사는 저장소가 한다
  on('removeProvider', async (id) => deps.providers.remove(str(id)))
  on('setFolderProvider', async (dir, id) => deps.providers.setFolder(workspace(dir), str(id)))
  on('setProvider', async (key, id) => manager.setProvider(str(key), str(id)))
  on('setAgent', async (key, agent) => manager.setAgent(str(key), deps.agents.some((a) => a.id === agent) ? (agent as string) : bad()))
  on('usage', async () => deps.usage())
  on('revealLink', async (key, ref) => revealFileLink(manager.dirOf(str(key)), str(ref),
    (file) => deps.confirm(`프로젝트 폴더 밖의 항목입니다. Finder에서 볼까요?\n\n${file}`), deps.reveal))
  on('importPicture', async (input, mode) => {
    if (typeof input === 'string') {
      if (mode !== 'view' && mode !== 'attach') return bad()
      const url = imageUrl(input)
      if (!url) {
        deps.imageIssue?.('imageAddress')
        return { problem: 'imageAddress' }
      }
      if (mode === 'attach' && !(await deps.confirm(url.host + '에서 이미지를 받아 이 대화의 초안에 첨부할까요?\n전송 전 미리 확인할 수 있습니다.')))
        return { problem: 'cancelled' }
    } else if (mode !== 'file' || !(input instanceof Uint8Array) || !input.byteLength || input.byteLength > MAX_IMAGE_BYTES) return bad()
    const result = await importImage(input)
    if ('problem' in result && result.problem !== 'cancelled') deps.imageIssue?.(result.problem)
    return result
  })
  on('picture', async (key, ref, manual, entryId) => {
    if (manual !== undefined && typeof manual !== 'boolean' && manual !== 'thumbnail') bad()
    if (!str(ref).length || str(ref).length > 4096) bad()
    if (entryId !== undefined && (!str(entryId).length || str(entryId).length > 512)) bad()
    const confirm = manual === true ? (file: string) => deps.confirm(`프로젝트 폴더 밖의 이미지를 이 대화에 표시할까요?\n\n${file}`) : undefined
    return manager.picture(str(key), str(ref), confirm, manual === 'thumbnail', entryId as string | undefined)
  })
  on('diff', async (key, path) => deps.readDiff(manager.dirOf(str(key)), str(path)))
}
