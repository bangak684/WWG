import { createHash } from 'node:crypto'
import { redactCredentials } from './redact'
import { RecordFiles } from './record-files'
import type { Entry, SessionView } from '../shared/types'
import type { Branch, Line } from './branch'
import { textHistory } from './branch'
import type { Checkpoint } from './checkpoints'
import type { Vault } from './providers'

export type TurnRef = { dir: string; agent: string; sessionId: string }
type Identity = { id: string; text: string; chain: string }
export type Point = Identity & { data?: Checkpoint; reason?: string; team?: boolean }
export type Book = {
  branch?: Branch
  history?: Line[]
  clipped?: boolean
  points: Point[]
  undo?: { target: string; data: Checkpoint }
}
type Marks = NonNullable<SessionView['checkpoints']>
const mb = 1024 * 1024
const MAX = 24 * mb
export const TURN_BUDGET = 256 * mb
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const filename = (r: TurnRef) => digest(JSON.stringify([r.dir,r.agent,r.sessionId])) + '.wwg'
const damage = '복원 기록을 확인할 수 없어 기존 파일을 보존합니다.'

// session/load에서 ACP가 사용자 글 UUID를 바꿀 수 있다. 순서와 앞선 글 전체의 지문이 같을 때만 연결한다.
function identities(entries: Entry[]) {
  let chain = ''
  const users: Identity[] = []
  for (const e of entries) {
    if (e.kind !== 'user' || e.id.startsWith('branch-')) continue
    const body = e.text.replace(/(?:\n\n)?첨부 이미지 파일 \/[^ \n]+\/wwg-[^ \n]+\/[^\n]+/g, '').trim()
    const text = digest(body.replaceAll('\r\n','\n'))
    chain = digest(chain + ':' + text)
    users.push({ id: e.id, text, chain })
  }
  return users
}

export function pointFor(view: SessionView, id: string, data?: Checkpoint, reason?: string): Point {
  const user = identities(view.entries).find(entry => entry.id === id)
  if (!user) throw new Error('질문을 확인할 수 없습니다.')
  return { ...user, data, reason }
}

export function linked(view: SessionView, book: Book) {
  const users = identities(view.entries)
  const marks: Marks = []
  const match = new Map<string, number>()
  const rolled = book.undo ? book.points.findIndex(p => p.id === book.undo!.target) : -1
  for (const [i, p] of book.points.entries()) {
    if (rolled >= 0 && !book.points[rolled].team && i > rolled) continue
    const entry = users.find(e => (e.id === p.id && e.text === p.text) || e.chain === p.chain)
    if (!entry || match.has(entry.id)) continue
    const undo = book.undo?.target === p.id
    const point = undo ? book.undo!.data : p.data
    // Claude의 일반 질문은 CLI 자체 기록을 사용한다. 앱이 기록한 각 팀의 파일은 서로 독립적이다.
    const tail = p.team ? [p] : book.points.slice(i, rolled >= 0 && !undo ? rolled : undefined)
    const unavailable = tail.find(q => q.reason || q.data?.anchor !== p.data?.anchor)
    const reason = undo ? undefined : unavailable?.reason ?? (unavailable ? '중간에 작업 폴더 또는 Git 기준점이 바뀌었습니다.' : undefined)
    match.set(entry.id, i)
    marks.push({ id: entry.id, undo, ...(p.team && { team:true }), count: undo ? point!.changes.length :
      new Set(tail.flatMap(q => q.data?.changes.map(c => c.path) ?? [])).size, reason })
  }
  return { marks, match }
}

export function remember(book: Book, view: SessionView, fallback: boolean, branch?: Branch, point?: Point) {
  if (branch) book.branch = { ...branch, origin: { ...branch.origin, title: redactCredentials(branch.origin.title) },
    prefix: branch.prefix.map(line => ({ ...line, text: redactCredentials(line.text) })) }
  if (fallback) {
    const history = textHistory(view.entries.filter(e => !e.id.startsWith('branch-')))
    book.history = history.lines.map(line => ({ ...line, text: redactCredentials(line.text) }))
    book.clipped ||= history.clipped
  } else {
    delete book.history
    delete book.clipped
  }
  if (!point) return
  discardUndone(book)
  book.points.push(point)
  book.points = book.points.slice(-30)
}

export function discardUndone(book: Book) {
  if (!book.undo) return
  const i = book.points.findIndex(p => p.id === book.undo?.target)
  if (i >= 0) book.points.splice(i, book.points[i].team ? 1 : book.points.length - i)
  delete book.undo
}

function parseBook(raw: string, name: string): Book {
  const { version, id, book } = JSON.parse(raw)
  if (version !== 1 || id !== name || !Array.isArray(book?.points) || book.points.length > 30) throw new Error(damage)
  return book
}

export class TurnStore {
  readonly files: RecordFiles
  private sweep?: Promise<void>
  constructor(root: string, vault: Vault, legacy?: string) {
    this.files = new RecordFiles(root, vault, 'wwg', parseBook, legacy)
  }
  available() { return this.files.available() }

  async read(ref: TurnRef): Promise<Book> {
    const name = filename(ref)
    try {
      const raw = await this.files.read(name)
      return raw === undefined ? { points: [] } : parseBook(raw, name)
    } catch { throw new Error(damage) }
  }

  async write(ref: TurnRef, book: Book) {
    const name = filename(ref)
    // 되돌리기 취소용 공간을 따로 남긴다. 이전 기록은 오래된 것부터 줄인다.
    let total = 0
    for (let i = book.points.length - 1; i >= 0; --i) {
      total += Buffer.byteLength(JSON.stringify(book.points[i]))
      if (total <= 11 * mb) continue
      if (i === book.points.length - 1 || book.undo?.target === book.points[i].id) {
        book.points[i].data = undefined
        book.points[i].reason = '파일 변경이 너무 커서 기록하지 못했습니다.'
        book.points.splice(0, i)
      } else book.points.splice(0, i + 1)
      break
    }
    const data = JSON.stringify({ version: 1, id: name, book })
    if (Buffer.byteLength(data) > MAX) throw new Error('복원 기록의 저장 한도를 넘었습니다.')
    await this.files.write(name, data)
    this.sweep ??= this.trim().catch(() => {}).finally(() => { this.sweep = undefined })
  }

  remove(ref: TurnRef) { return this.files.remove(filename(ref)) }
  trim() { return this.files.trim(TURN_BUDGET) }
}
