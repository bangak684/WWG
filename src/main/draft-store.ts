import { createHash } from 'node:crypto'
import { redactCredentials } from './redact'
import { RecordFiles } from './record-files'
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

function parseDraft(text: string, name: string) {
  const row = record.parse(JSON.parse(text))
  if (filename(row.id) !== name) throw Error('초안 식별자가 다릅니다.')
  return row
}

// 초안 본문과 폴더 이름을 함께 보관한다. 첨부 파일 본문은 저장하지 않는다.
export class DraftStore {
  private pending = new Map<string, Promise<void>>()
  private changed = new Map<string, symbol>()
  private failed = new Set<string>()
  readonly files: RecordFiles
  constructor(dir: string, vault: Vault, legacy?: string) {
    this.files = new RecordFiles(dir, vault, 'draft', parseDraft, legacy)
  }
  expire() { return this.files.trim(Infinity, Date.now() - 7 * 86400_000) }
  get busy() { return this.pending.size > 0 }
  get unsavedCount() { return this.failed.size }
  async drain() { while (this.busy) await Promise.allSettled([...this.pending.values()]) }
  async read() {
    const items: StoredDraft[] = []
    let failed = false
    await this.expire()
    for (const name of await this.files.names()) {
      try {
        const data = await this.files.read(name)
        if (data !== undefined) items.push(parseDraft(data, name))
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
      const name = filename(row.id)
      if (!row.text) return this.files.remove(name)
      await this.files.write(name, JSON.stringify({ ...row, title: redactCredentials(row.title), text: redactCredentials(row.text) }), retry, () => this.changed.get(row.id) === version)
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
