import { thumbnail } from './thumbnail'
import { randomUUID } from 'node:crypto'
import { constants, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { mkdtemp, open, realpath, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_IMAGES, MAX_IMAGE_BASE64, type ImageInput } from '../shared/attachments'
import { isPicturePath, PREVIEW_LIMIT, type PreviewReply } from '../shared/pictures'

// 원본 데이터는 대화 상태나 IPC 이벤트마다 복사하지 않는다. 세션을 닫거나 한도를 넘으면 버린다.
export function createPictureStore(limit = MAX_IMAGES * (MAX_IMAGE_BASE64 + 48)) {
  const saved = new Map<string, { key: string; data: string }>()
  let size = 0
  const forget = (id: string) => {
    size -= saved.get(id)?.data.length ?? 0
    saved.delete(id)
  }
  return {
    keep(key: string, data: string) {
      if (!data.startsWith('data:')) return data
      const id = 'attachment:' + randomUUID()
      saved.set(id, { key, data })
      size += data.length
      for (const oldest of saved.keys()) {
        if (size <= limit) break
        forget(oldest)
      }
      return id
    },
    get(key: string, id: string): PreviewReply {
      const row = saved.get(id)
      return row?.key === key ? { data: row.data } : { problem: 'expired' }
    },
    drop(key: string) {
      for (const [id, row] of saved) if (row.key === key) forget(id)
    },
  }
}

export function signature(b: Buffer): string | null {
  if (b.length < 12) return null
  if (b.readBigUInt64BE(0) === 0x89504e470d0a1a0an) return 'image/png'
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg'
  if (['GIF87a', 'GIF89a'].includes(b.toString('latin1', 0, 6))) return 'image/gif'
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

// 이미지 블록을 받지 않는 로컬 CLI도 파일을 열 수 있다. 전송할 때만 복사한다.
// 사용자 파일의 이름이나 경로가 명령문에 섞이지 않게 하고 원본은 건드리지 않는다.
export async function stagePictures(images: ImageInput[]) {
  const dir = await mkdtemp(join(tmpdir(), 'wwg-images-'))
  const paths: string[] = []
  const discard = () => {
    try { rmSync(dir, { recursive: true, force: true }) }
    catch { console.warn('WWG: 임시 첨부 파일을 정리하지 못했습니다.') }
  }
  try {
    for (const image of images) {
      const bytes = Buffer.from(image.data, 'base64')
      const mime = signature(bytes)
      if (!mime || mime !== image.mediaType) throw new Error('이미지 파일 형식을 확인하세요.')
      const file = join(dir, 'image-' + (paths.length + 1) + '.' + mime.slice(6).replace('jpeg', 'jpg'))
      await writeFile(file, bytes, { mode: 0o600, flag: 'wx' })
      paths.push(file)
    }
    return { paths, discard }
  } catch (error) {
    discard()
    throw error
  }
}

function inside(dir: string, file: string) {
  const path = relative(dir, file)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

// 파일 경로는 현재 세션의 작업 폴더를 기준으로 해석한다. 외부 파일은 사용자가 선택한 후에만 확인한다.
export async function readPicture(dir: string, input: string, confirm?: (file: string) => Promise<boolean>, preview = false): Promise<PreviewReply> {
  if (!input || input.length > 4096 || /[\u0000-\u001f\u007f]/.test(input) || input.startsWith('//')) return { problem: 'format' }
  try {
    const fileUrl = /^file:\/\/\//i.test(input)
    if (!fileUrl && /^[a-z][\w+.-]*:/i.test(input)) return { problem: 'format' }
    const path = fileUrl ? fileURLToPath(input) : input
    if (!isPicturePath(path) || /[\u0000-\u001f\u007f]/.test(path)) return { problem: 'format' }
    const root = resolve(dir)
    const wanted = resolve(root, path)
    if (!inside(root, wanted) && !confirm) return { problem: 'outside' }
    const canonical = await realpath(wanted)
    if (!isPicturePath(canonical)) return { problem: 'format' }
    if (!inside(await realpath(root), canonical) && !(await confirm?.(canonical))) return { problem: 'outside' }
    const before = await stat(canonical)
    if (!before.isFile()) return { problem: 'format' }
    if (before.size > PREVIEW_LIMIT) return { problem: 'large' }
    const file = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (!info.isFile() || info.ino !== before.ino || info.dev !== before.dev || (await realpath(canonical)) !== canonical) return { problem: 'missing' }
      if (info.size > PREVIEW_LIMIT) return { problem: 'large' }
      const bytes = Buffer.alloc(info.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) return { problem: 'missing' }
        offset += bytesRead
      }
      const mime = signature(bytes)
      if (!mime) return { problem: 'format' }
      return preview ? thumbnail(bytes) : { data: 'data:' + mime + ';base64,' + bytes.toString('base64') }
    } finally { await file.close() }
  } catch {
    return { problem: 'missing' }
  }
}
