import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { StoredDraft } from '../shared/types'
import type { Vault } from './providers'

const record = z.object({
  id: z.string().min(1).max(8192), kind: z.enum(['session', 'chat', 'batch', 'queued']),
  effort: z.string().max(32).nullable().optional(), images: z.number().int().nonnegative().max(5).optional(),
  text: z.string().max(1_000_000), at: z.number().int().nonnegative(), title: z.string().max(1024),
  agent: z.string().max(180), dir: z.string().max(4096), session: z.string().max(4096).nullable(),
})
const filename = (id: string) => createHash('sha256').update(id).digest('hex') + '.draft'

// 초안 본문과 폴더 이름을 한꺼번에 암호화한다. 첨부 파일 본문은 저장하지 않는다.
export class DraftStore {
  private pending = new Map<string, Promise<void>>()
  private changed = new Map<string, symbol>()
  private failed = new Set<string>()
  constructor(private dir: string, private vault: Vault) {}
  get busy() { return this.pending.size > 0 }
  get unsavedCount() { return this.failed.size }
  async drain() { while (this.busy) await Promise.allSettled([...this.pending.values()]) }
  async read() {
    const items: StoredDraft[] = []
    let failed = false
    if (!existsSync(this.dir)) return { items, failed }
    for (const name of readdirSync(this.dir)) {
      if (!/^[0-9a-f]{64}\.draft$/.test(name)) continue
      try {
        const data = await this.vault.decrypt(readFileSync(join(this.dir, name)))
        const row = record.parse(JSON.parse(data))
        if (filename(row.id) !== name) throw new Error()
        items.push(row)
      } catch { failed = true }
    }
    return { items, failed }
  }
  write(input: unknown, retry = false) {
    const parsed = record.safeParse(input)
    if (!parsed.success) throw new Error('초안이 너무 길거나 잘못된 형식입니다.')
    const row = parsed.data
    const version = Symbol()
    this.changed.set(row.id, version)
    const apply = async () => {
      if (this.changed.get(row.id) !== version) return
      const path = join(this.dir, filename(row.id))
      if (!row.text) {
        if (existsSync(path)) unlinkSync(path)
        return
      }
      if (!await this.vault.available(retry)) throw new Error('키체인을 사용할 수 없습니다.')
      const bytes = await this.vault.encrypt(JSON.stringify(row))
      if (this.changed.get(row.id) !== version) return
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
      const tmp = path + '.' + randomUUID()
      writeFileSync(tmp, bytes, { mode: 0o600, flag: 'wx' })
      renameSync(tmp, path)
    }
    const result = (this.pending.get(row.id) ?? Promise.resolve()).then(apply, apply).then(() => {
      if (this.changed.get(row.id) === version) this.failed.delete(row.id)
    }, (error) => {
      if (this.changed.get(row.id) === version) this.failed.add(row.id)
      throw error
    }).finally(() => {
      if (this.changed.get(row.id) === version) {
        this.changed.delete(row.id)
        this.pending.delete(row.id)
      }
    })
    this.pending.set(row.id, result)
    return result
  }
}
