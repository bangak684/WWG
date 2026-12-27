import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isLocalLink } from '../shared/links'
import { isPicturePath, PREVIEW_LIMIT, type PreviewReply } from '../shared/pictures'
import type { Entry, SessionView } from '../shared/types'
import { documentFolders } from './acp-pictures'
import { inside, pictureBytes, pictureReply, readPicture } from './pictures'

type Reply = Extract<Entry, { kind: 'assistant' }>
type History = Pick<SessionView, 'entries' | 'dir' | 'sessionId' | 'agent'>
type Stored = { file: string; digest: string; size: number }
export type DshPictures = Map<string, Stored | { folders: string[] }>
export type DshRead = (session: string, dir: string, call: string, file: string, preview: boolean) => Promise<PreviewReply | undefined>

// 구버전 WWG는 Markdown 안의 상대 경로만 남겼다. 읽은 문서의 디렉터리만 복구한다.
export function indexDshDocument(index: DshPictures, dir: string, data?: { name?: string; callId?: string; arguments?: string }) {
  const id = data?.callId
  const args = data?.arguments
  if (typeof id !== 'string' || !/^[\w.-]{1,256}$/.test(id)) return
  index.delete(id) // 같은 호출 ID가 재사용되면 앞선 그림과 문서 폴더가 남지 않게 한다.
  if (data?.name !== 'bash' || typeof args !== 'string' || args.length > 32768 || !/\.(?:mdx?|markdown)\b/i.test(args)) return
  try {
    const { command, cwd } = JSON.parse(args)
    if (typeof command !== 'string') return
    const folders = documentFolders(command, typeof cwd === 'string' ? cwd : '.')
      .filter(f => !f.startsWith('~/')).map(f => resolve(dir, f)).filter(f => inside(dir, f) && f !== dir)
    if (folders.length) index.set(id, { folders })
    if (index.size > 512) index.delete(index.keys().next().value!)
  } catch { /* 이전 하네스의 다른 인자 형식은 건너뛴다. */ }
}

// 이미 읽는 dsh 세션 기록에서 성공한 단일 이미지 결과만 색인한다. 본문이나 첨부 바이트는 보관하지 않는다.
export function indexDshPicture(index: DshPictures, dir: string, data: {
  message?: { toolCallId?: string; isError?: boolean; content?: { type?: string; attachment?: { attachmentId?: string; bytes?: number } }[] }
  meta?: { path?: string }
} | undefined) {
  const msg = data?.message
  const id = msg?.toolCallId
  const path = data?.meta?.path
  if (typeof id !== 'string' || !/^[\w.-]{1,256}$/.test(id)) return
  const previous = index.get(id)
  if (msg?.isError || (previous && 'file' in previous)) index.delete(id)
  if (msg?.isError || !Array.isArray(msg?.content) || typeof path !== 'string') return
  const images = msg.content.filter(part => part?.type === 'image')
  if (images.length !== 1) return
  const { attachmentId, bytes } = images[0].attachment ?? {}
  const file = projectFile(dir, path)
  if (!file || typeof attachmentId !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(attachmentId) ||
    !bytes || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > PREVIEW_LIMIT) return
  index.set(id, { file, digest: attachmentId.slice(7), size: bytes })
  if (index.size > 512) index.delete(index.keys().next().value!)
}

export async function readDshObject(home: string, index: DshPictures, dir: string, call: string, file: string, preview: boolean) {
  const saved = index.get(call)
  if (!saved || !inside(dir, file)) return
  if ('folders' in saved) return inFolders(dir, saved.folders, relative(dir, file), preview)
  if (saved.file !== file) return
  const { digest, size } = saved
  const object = join(await realpath(home), 'attachments', 'v1', 'objects', digest.slice(0, 2), digest)
  if (await realpath(object) !== object) return
  const bytes = await pictureBytes(object)
  if (!Buffer.isBuffer(bytes) || bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== digest) return
  const reply = await pictureReply(bytes, preview)
  if ('data' in reply) return { ...reply, archived: true }
}

async function inFolders(dir: string, folders: string[], name: string, preview: boolean) {
  let found: PreviewReply | undefined
  for (const folder of new Set(folders)) {
    const reply = await readPicture(dir, join(folder, name), undefined, preview)
    if (!('data' in reply)) continue
    if (found) return // 같은 이름의 다른 이미지가 있으면 임의로 고르지 않는다.
    found = reply
  }
  return found
}

function localImagePath(path: string) {
  if (!isLocalLink(path) || !isPicturePath(path) || path.startsWith('~/')) return
  try {
    const bare = path.split(/[?#]/, 1)[0]
    // 도구가 파일명을 그대로 보낸 경우 ‘100%.png’의 %는 이스케이프가 아니다.
    const raw = isPicturePath(bare) ? bare : path
    const decoded = decodeURIComponent(raw.replace(/%(?![a-f\d]{2})/gi, '%25'))
    if (decoded.split(sep).includes('..')) return
    const file = /^file:/i.test(path) ? fileURLToPath(path) : decoded
    if (isLocalLink(file) && !file.startsWith('~/') && !/^file:/i.test(file) && isPicturePath(file)) return file
  } catch { /* 잘못된 파일 주소는 후보에서 제외한다. */ }
}

function projectFile(dir: string, path: string) {
  const local = localImagePath(path)
  if (!local) return
  const file = resolve(dir, local)
  if (inside(dir, file)) return file
}

// 파일명만 적힌 답변은 같은 질문에서 도구가 보여 준 경로를 우선한다.
// 이전 질문에서는 같은 이름의 경로가 하나로 정해질 때만 사용한다. 폴더를 검색하지 않는다.
function locate(view: History, at: number, ref: string) {
  const entry = view.entries[at]
  if (entry?.kind !== 'assistant') return
  const path = localImagePath(ref)
  if (!path) return
  const wanted = resolve(view.dir, path)
  if (!inside(view.dir, wanted)) return
  const suffix = isAbsolute(path) ? undefined : sep + path.replace(/^\.\//, '')
  const matches = new Map<string, Reply>()
  const folders = new Set<string>()
  let current = true
  for (let i = at; i >= (entry.picture ? at : 0); --i) {
    const e = view.entries[i]
    if (e.kind === 'user') {
      if (current && matches.size) break
      current = false
    }
    if (e.kind !== 'assistant' || !e.picture || !e.id.startsWith('picture:')) continue
    for (const source of [e.picture, ...(e.pictureFallbacks ?? [])]) {
      const file = projectFile(view.dir, source)
      if (!file) continue
      if (file === wanted) return { file, entry: e }
      if (!entry.picture && suffix && file.endsWith(suffix) && !matches.has(file)) matches.set(file, e)
      if (current) folders.add(dirname(file))
    }
  }
  if (matches.size === 1) {
    const [file, entry] = matches.entries().next().value!
    return { file, entry }
  }
  if (!matches.size && !entry.picture && suffix === sep + basename(path)) {
    if (folders.size === 1) return { file: join(folders.values().next().value!, basename(path)) }
    // 답변에서 폴더와 파일 이름을 따로 표시한 경우. 명시한 프로젝트 하위 경로만 시도한다.
    const named = new Set<string>()
    for (const m of entry.text.matchAll(/\x60([^\x60\n]{1,1024}\/)\x60/g)) {
      if (!isLocalLink(m[1]) || m[1].startsWith('~/') || m[1].split('/').includes('..')) continue
      const folder = resolve(view.dir, m[1])
      if (inside(view.dir, folder)) named.add(folder)
      if (named.size > 8) return
    }
    if (named.size) return { folders: [...named], name: basename(path) }
  }
}

// 원래 경로가 없을 때만 호출한다. 추측한 경로에는 외부 파일 열기 승인을 전달하지 않는다.
export async function recoverDshPicture(view: History, entryId: string, ref: string, preview: boolean,
  cached: (id: string) => Promise<PreviewReply>, archived?: DshRead): Promise<PreviewReply | undefined> {
  if (view.agent !== 'deepseek') return
  const found = locate(view, view.entries.findLastIndex(e => e.id === entryId), ref)
  if (!found) return
  if (found.folders) return inFolders(view.dir, found.folders, found.name, preview)
  const { file, entry } = found
  if (file !== resolve(view.dir, ref)) {
    const local = await readPicture(view.dir, file, undefined, preview)
    if ('data' in local) return local
    if (local.problem !== 'missing') return
  }
  if (entry?.picture?.startsWith('attachment:')) {
    const reply = await cached(entry.picture)
    if ('data' in reply) return reply
  }
  const call = entry && /^picture:([\w.-]{1,256}):(?:file:)?\d+$/.exec(entry.id)?.[1]
  if (!archived || !view.sessionId || !call) return
  return archived(view.sessionId, view.dir, call, file, preview).catch(() => undefined)
}
