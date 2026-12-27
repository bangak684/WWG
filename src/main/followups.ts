import type { TeamSettings } from '../shared/team-settings'
import { randomUUID } from 'node:crypto'
import { MAX_IMAGES, type ImageInput } from '../shared/attachments'
import { cliCause } from '../shared/diagnostics'
import type { Outbox, SessionView, StoredDraft, QueuedMessage } from '../shared/types'
import { isEffort } from './validate'

export type Backup = (row: StoredDraft, retry?: boolean) => Promise<void>
export type Followup = { id: string; cooperation?: TeamSettings; text: string; effort: string | null; implicitEffort: boolean; model: string | null; images: ImageInput[]; backup?: QueuedMessage['backup']; issue?: string; record?: StoredDraft }
export function acceptsEffort(view: SessionView, effort: unknown) {
  return effort === null || (isEffort(effort) && view.effortChoices.some(c => c.value === effort))
}

export function followupPause(cause: ReturnType<typeof cliCause>) {
  if (cause === 'auth') return '로그인이나 API 키를 확인한 뒤 전송을 재개하세요.'
  if (cause === 'quota') return '사용 한도를 확인한 뒤 전송을 재개하세요.'
  if (cause === 'access') return '권한이 거절되었습니다. 대기 메시지를 확인한 뒤 전송을 재개하세요.'
  if (cause === 'resume') return '대화 연결을 확인한 뒤 전송을 재개하세요.'
}

// 본문만 별도 초안으로 보관한다. 첨부 원본은 메모리에만 두고 화면에는 미리보기와 개수만 보낸다.
export class Followups {
  constructor(private write?: Backup) {}
  readonly items: Followup[] = []
  paused?: string
  delivering?: string
  interrupting?: string
  get next() {
    return this.items.find(item => !item.issue)
  }
  add(view: SessionView, text: string, images: ImageInput[], requested?: string | null) {
    if (this.items.length >= 10) throw new Error('메시지는 한 번에 10개까지 대기할 수 있습니다.')
    const count = this.items.reduce((n,i) => n + i.images.length, images.length)
    if (count > MAX_IMAGES) throw new Error('대기 중인 이미지는 모두 합해 ' + MAX_IMAGES + '장까지 보관할 수 있습니다.')
    const last = this.items.findLast(item => !item.issue)
    const effort = requested === undefined ? (last ? last.effort : view.effort) : requested
    if (!acceptsEffort(view, effort)) throw new Error('이 모델에서 지원하는 추론 강도를 선택하세요.')
    const implicitEffort = requested === undefined && (!last || last.implicitEffort)
    const item: Followup = { id:randomUUID(), text, effort, implicitEffort, images, model:view.model }
    this.items.push(item)
    if (this.write && text.trim()) {
      item.record = { id: 'queued:' + item.id, kind:'queued', at: Date.now(), title:view.title.slice(0,1024), text,
        effort, images:images.length, dir:view.dir, agent:view.agent, session:view.sessionId }
    }
    return item
  }
  // 설정을 바꾸던 중에 추가한 질문만 있다. 사용자가 고른 강도 및 이를 이은 질문은 보존한다.
  applySettings(view: SessionView) {
    const changed: Followup[] = []
    for (const item of this.items) {
      item.model = view.model
      if (!item.implicitEffort || item.effort === view.effort) continue
      item.effort = view.effort
      if (item.record) {
        item.record = { ...item.record, effort: item.effort }
        item.backup = undefined
      }
      changed.push(item)
    }
    return changed
  }
  async backup(item: Followup, retry = false) {
    if (!this.write || !item.record || item.backup === 'saving' || item.backup === 'saved') return
    item.backup = 'saving'
    const record = item.record
    try {
      await this.write(record, retry)
      if (item.record === record) item.backup = 'saved'
    } catch {
      if (item.record === record) item.backup = 'failed'
    }
  }
  find(id: string) {
    const item = this.items.find(q => q.id === id)
    if (!item) throw new Error('이미 보냈거나 취소한 메시지입니다.')
    if (this.delivering === id || this.interrupting === id) throw new Error('전송을 준비하고 있습니다.')
    return item
  }
  remove(item: Followup) {
    const index = this.items.indexOf(item)
    if (index < 0) return
    this.items.splice(index,1)
    if (item.record && this.write) {
      // DraftStore는 id별로 순서를 보장하므로 저장 도중의 삭제가 먼저 끝나지 않는다.
      try { void this.write({ ...item.record, text:'' }).catch(()=>{}) } catch { /* 종료 경고에서 저장 오류를 알린다. */ }
    }
    if (!this.items.length) this.paused = undefined
  }
  stop(reason: string) {
    this.interrupting = undefined
    if (this.items.length) this.paused ??= reason
  }
  // 답변 하나의 실패는 다음 질문에 전파하지 않는다. 같은 연결에서 계속 막힐 때만 글을 보존한다.
  afterError(message: string) {
    if (!this.items.length || this.paused) return
    const pause = followupPause(cliCause(message))
    if (pause) this.stop(pause)
  }
  snapshot(): Outbox | undefined {
    if (!this.items.length) return undefined
    return {
      paused: this.paused, delivering: this.delivering, interrupting: this.interrupting,
      items: this.items.map(({id,text,images,effort,backup,issue}) => ({id,backup,issue,preview:text.trim().slice(0,260),effort,images:images.length})),
    }
  }
}
