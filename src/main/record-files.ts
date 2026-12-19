import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Vault } from './providers'

const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
const damaged = () => new Error('기록 파일을 확인할 수 없어 원본을 보존합니다.')
const prefix = Buffer.from('WWG-SEALED-1\n')
const locked = (b: Buffer) => b.subarray(0, prefix.length).equals(prefix)
const stat = (path: string) => lstat(path).catch(e => { if (!missing(e)) throw e })

async function directory(dir: string, create = false) {
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 })
  const info = await stat(dir)
  if (info && !info.isDirectory()) throw damaged()
  return !!info
}

async function load(path: string, max: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(e => { if (!missing(e)) throw e })
  if (!file) return
  try {
    const info = await file.stat()
    if (!info.isFile() || info.nlink !== 1 || info.size > max) throw damaged()
    const bytes = await file.readFile()
    if (bytes.length !== info.size) throw damaged()
    return { bytes, info }
  } finally { await file.close() }
}

async function replace(path: string, bytes: Buffer, modified?: Date) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 })
    if (modified) await utimes(tmp, modified, modified)
    await rename(tmp, path)
  } finally { await unlink(tmp).catch(() => {}) }
}

// 새 기록은 이전 버전과 다른 디렉터리에 둔다. 변환과 자동 저장은 같은 순서로 처리한다.
export class RecordFiles {
  private tail = Promise.resolve()
  private readonly mode: string
  private readonly pending: string
  private readonly pattern: RegExp
  private readonly max: number
  constructor(private root: string, private vault: Vault, ext: 'draft' | 'wwg',
    private validate: (text: string, name: string) => void, private legacy?: string) {
    this.mode = join(root, '.encrypted')
    this.pending = join(root, '.converting')
    this.pattern = new RegExp('^[a-f0-9]{64}[.]' + ext + '$')
    this.max = (ext === 'draft' ? 8 : 25) * 1024 * 1024
  }
  private run<T>(work: () => Promise<T>) {
    const job = this.tail.then(work)
    this.tail = job.then(() => {}, () => {})
    return job
  }
  private async list(dir?: string) {
    return dir && await directory(dir) ? (await readdir(dir)).filter(n => this.pattern.test(n)) : []
  }
  private path(name: string) {
    if (!this.pattern.test(name)) throw damaged()
    return join(this.root, name)
  }
  private async encrypted() {
    return await directory(this.root) && !!await stat(this.mode)
  }
  private async encode(text: string, encrypt: boolean, retry = false) {
    if (encrypt && !await this.vault.available(retry)) throw Error('키체인을 사용할 수 없습니다.')
    const bytes = encrypt ? Buffer.concat([prefix, await this.vault.encrypt(text)]) : Buffer.from(text)
    if (bytes.length > this.max) throw Error('기록의 저장 한도를 넘었습니다.')
    return bytes
  }
  private async decode(bytes: Buffer) {
    if (!locked(bytes)) return bytes.toString('utf8')
    if (!await this.encrypted()) throw damaged()
    return this.vault.decrypt(bytes.subarray(prefix.length))
  }
  available() { return this.run(async () => !await this.encrypted() || this.vault.available()) }
  names() { return this.run(() => this.list(this.root)) }
  state() {
    return this.run(async () => ({
      encrypted: await this.encrypted(), incomplete: !!await stat(this.pending), legacy: (await this.list(this.legacy)).length,
    }))
  }
  read(name: string) {
    return this.run(async () => {
      if (!await directory(this.root)) return
      const file = await load(this.path(name), this.max)
      if (file) return this.decode(file.bytes)
    })
  }
  write(name: string, text: string, retry = false, current = () => true) {
    return this.run(async () => {
      const encrypted = await this.encrypted()
      const bytes = await this.encode(text, encrypted, retry)
      if (!current()) return
      await directory(this.root, true)
      await replace(this.path(name), bytes)
    })
  }
  remove(name: string) {
    return this.run(async () => {
      if (await directory(this.root)) await unlink(this.path(name)).catch(e => { if (!missing(e)) throw e })
    })
  }
  // 새로 켤 때는 먼저 암호화를 강제하고 끌 때는 모든 복호화가 끝난 뒤에만 해제한다.
  // 중단되면 각 파일의 머리글로 형식을 구분하고 설정에 미완료 상태를 표시한다.
  setEncrypted(enabled: boolean) {
    return this.run(async () => {
      if (!await this.vault.available(true)) throw Error('키체인 접근을 확인하세요. 저장 방식을 변경하지 않았습니다.')
      await directory(this.root, true)
      await replace(this.pending, Buffer.alloc(0))
      if (enabled) await replace(this.mode, Buffer.alloc(0))
      for (const name of await this.list(this.root)) {
        const path = join(this.root, name)
        const file = await load(path, this.max)
        if (!file || locked(file.bytes) === enabled) continue
        const text = await this.decode(file.bytes)
        this.validate(text, name)
        const bytes = await this.encode(text, enabled)
        if (enabled && await this.decode(bytes) !== text) throw damaged()
        await replace(path, bytes, file.info.mtime)
      }
      if (!enabled) await unlink(this.mode).catch(e => { if (!missing(e)) throw e })
      await unlink(this.pending)
    })
  }
  // 명시적으로 가져온 경우만 기존 키체인을 연다. 충돌, 손상, 검증 실패 시 원본은 남긴다.
  importLegacy(maxBytes = Infinity) {
    return this.run(async () => {
      const names = await this.list(this.legacy)
      const counts = { moved: 0, skipped: 0, failed: 0 }
      if (!names.length || !this.legacy) return counts
      if (!await this.vault.available(true)) throw Error('키체인 접근을 확인하세요. 이전 기록은 그대로 남아 있습니다.')
      await directory(this.root, true)
      const encrypted = await this.encrypted()
      let remaining = maxBytes
      if (Number.isFinite(maxBytes)) for (const name of await this.list(this.root)) {
        remaining -= (await stat(this.path(name)))?.size ?? 0
      }
      for (const name of names) {
        const src = join(this.legacy, name)
        const dest = join(this.root, name)
        try {
          if (await stat(dest)) { counts.skipped++; continue }
          const old = await load(src, this.max)
          if (!old) continue
          const text = await this.vault.decrypt(old.bytes)
          this.validate(text, name)
          const bytes = await this.encode(text, encrypted)
          if (bytes.length > remaining) { counts.failed++; continue }
          await replace(dest, bytes, Number.isFinite(maxBytes) ? old.info.mtime : undefined)
          remaining -= bytes.length
          const saved = await load(dest, this.max)
          if (!saved || await this.decode(saved.bytes) !== text) throw damaged()
          const check = await stat(src)
          if (check?.ino !== old.info.ino || check.ctimeMs !== old.info.ctimeMs) throw damaged()
          await unlink(src)
          counts.moved++
        } catch { counts.failed++ }
      }
      return counts
    })
  }
  trim(maxBytes: number, oldest = 0) {
    return this.run(async () => {
      const files = []
      for (const name of await this.list(this.root)) {
        const path = join(this.root, name)
        const info = await stat(path)
        if (info?.isFile()) files.push({ path, info })
      }
      let total = 0
      for (const {path,info} of files.sort((a,b) => b.info.mtimeMs - a.info.mtimeMs)) {
        total += info.size
        if ((total > maxBytes || info.mtimeMs < oldest) && (await stat(path))?.ino === info.ino) await unlink(path).catch(() => {})
      }
    })
  }
}
