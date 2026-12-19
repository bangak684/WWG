import { useSyncExternalStore } from 'react'
import type { StoredDraft, SessionView } from '../../shared/types'

let records: StoredDraft[] = []
let readFailed = false
const failed = new Map<string, StoredDraft>()
const writing = new Map<string, StoredDraft>()
const listeners = new Set<() => void>()
function sync() { for (const listener of listeners) listener() }
function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export function draftIssue() {
  if (failed.size) return `초안 ${failed.size}개의 변경 사항을 저장하지 못했습니다. 데이터 보관 설정과 디스크를 확인해 주세요.`
  return readFailed ? '일부 초안을 불러오지 못했습니다. 데이터 보관 설정과 디스크를 확인한 뒤 다시 열어 주세요.' : ''
}
export async function restoreDrafts(merge = false) {
  try {
    const reply = await window.wwg.savedDrafts()
    const incoming = merge ? reply.items.filter(d => !getDraft(d.id) && !writing.has(d.id) && !failed.has(d.id)) : reply.items
    records = (merge ? [...records, ...incoming] : incoming).sort((a, b) => b.at - a.at)
    readFailed = reply.failed
  } catch { readFailed = true }
  sync()
}
const recoveredCount = () => records.reduce((n,record)=>n+Number(record.kind === 'queued'),0)
export function useRecoveredCount() { return useSyncExternalStore(subscribe,recoveredCount,recoveredCount) }
export function useDrafts() { return useSyncExternalStore(subscribe, () => records, () => records) }
export function useDraftIssue() { return useSyncExternalStore(subscribe, draftIssue, draftIssue) }
export function useFailedDraftCount() { return useSyncExternalStore(subscribe, () => failed.size, () => failed.size) }
// 이전 저장의 응답이 늦게 도착해도 최신 글이나 삭제 요청을 되돌리지 않는다.
async function persist(row: StoredDraft, retry = false) {
  writing.set(row.id, row)
  try {
    await window.wwg.writeDraft(row, retry)
    if (writing.get(row.id) === row && failed.delete(row.id)) sync()
  } catch {
    if (writing.get(row.id) === row) {
      failed.set(row.id, row)
      sync()
    }
  } finally {
    if (writing.get(row.id) === row) writing.delete(row.id)
  }
}
export async function retryDraftWrites() {
  await Promise.all([...failed.values()].filter((d) => !writing.has(d.id)).map((row) => persist(row, true)))
}
export const getDraft = (id: string) => records.find((r) => r.id === id)
export const sessionDraft = (v: SessionView) => records.find((r) => r.kind === 'session' && r.dir === v.dir && r.agent === v.agent &&
  (r.id === 'session:' + v.key || (v.sessionId && r.session === v.sessionId)))
export function putDraft(data: Omit<StoredDraft, 'at'>) {
  const before = getDraft(data.id)
  if (before?.text === data.text && before.session === data.session && before.agent === data.agent && before.effort === data.effort || !before && !data.text) return
  const next = { ...data, title: data.title.slice(0, 1024), at: Date.now() }
  records = records.filter((v) => v.id !== next.id)
  if (next.text) records.unshift(next)
  sync()
  void persist(next)
}
export const discardDraft = (item: StoredDraft) => putDraft({ ...item, text: '' })
