import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { constants, closeSync, fstatSync, mkdirSync, openSync, readSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { MAX_IMAGE_BYTES, IMAGE_LIMIT } from '../shared/attachments'
import { signature } from './pictures'
import { FILE_LIMIT, type DeskFile } from '../shared/desk'

const valid = /^[a-f0-9-]{36}$/
function safeName(input: string) {
  const name = basename(input.replace(/\\/g, '/')).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069:]/g, '_').trim()
  if (!name || name.startsWith('.') || Buffer.byteLength(name) > 220) throw new Error('파일 이름을 확인하세요.')
  return name
}
function checkSize(bytes: Buffer, limit?: number) {
  if (bytes.length > Math.min(limit ?? MAX_IMAGE_BYTES, MAX_IMAGE_BYTES)) throw new Error('이미지는 한 장에 ' + IMAGE_LIMIT + '까지 가능합니다.')
  if (bytes.length > FILE_LIMIT && !signature(bytes)) throw new Error('이미지 외 파일은 8MB까지 가능합니다.')
}
function bounded(path: string, limit?: number) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Error('일반 파일을 선택하세요.')
    if (stat.size > Math.min(limit ?? MAX_IMAGE_BYTES, MAX_IMAGE_BYTES)) throw new Error('이미지 ' + IMAGE_LIMIT + ', 그 외 파일 8MB까지 가능합니다.')
    if (stat.size > FILE_LIMIT) {
      const head = Buffer.alloc(12)
      if (readSync(fd, head, 0, head.length, 0) !== head.length || !signature(head))
        throw new Error('이미지 외 파일은 8MB까지 가능합니다.')
    }
    const data = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, offset)
      if (!n) throw new Error('파일을 읽을 수 없습니다.')
      offset += n
    }
    checkSize(data, limit)
    return data
  } finally { closeSync(fd) }
}

export class DeskFiles {
  private picked = new Map<string, { file: DeskFile; path: string; at: number }>()
  constructor(private root: string) {}
  private folder(id: string) {
    if (!valid.test(id)) throw new Error('작업 번호 오류')
    return join(this.root, id)
  }
  pick(paths: string[]) {
    if (paths.length > 6) throw new Error('파일은 6개까지 선택하세요.')
    for (const [k, v] of this.picked) if (Date.now() - v.at > 86400000) this.picked.delete(k)
    return paths.map((path) => {
      const file = { id: randomUUID(), name: safeName(path), size: bounded(path).length }
      this.picked.set(file.id, { file, path, at: Date.now() })
      return file
    })
  }
  attach(id: string, tokens: string[]) {
    return tokens.map((token) => {
      const selected = this.picked.get(token)
      if (!selected) throw new Error('첨부 파일을 다시 선택하세요.')
      return this.put(id, selected.file.name, bounded(selected.path))
    })
  }
  put(id: string, fileName: string, bytes: Buffer, limit?: number): DeskFile {
    checkSize(bytes, limit)
    const file = { id: randomUUID(), name: safeName(fileName), size: bytes.length }
    const dir = join(this.folder(id), file.id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, file.name), bytes, { flag: 'wx', mode: 0o600 })
    return file
  }
  path(id: string, file: DeskFile) {
    if (!valid.test(file.id)) throw new Error('파일 번호 오류')
    return join(this.folder(id), file.id, safeName(file.name))
  }
  bytes(id: string, file: DeskFile, limit?: number) {
    return bounded(this.path(id, file), limit)
  }
  output(id: string) {
    const dir = join(this.folder(id), 'results')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return dir
  }
  collect(id: string) {
    const dir = this.output(id)
    const files: DeskFile[] = []
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (!item.isFile() || item.name.startsWith('.') || files.length >= 6) continue
      try { files.push(this.put(id, item.name, bounded(join(dir, item.name)))) } catch { /* 세션에서 원본 확인 */ }
    }
    return files
  }
  remove(id: string) { rmSync(this.folder(id), { force: true, recursive: true }) }
}
