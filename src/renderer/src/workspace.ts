import type { AgentChoice } from '../../shared/types'
import { chatAgent } from '../../shared/desk'
import { remoteName } from './remoteSessions'
import { pinnedRows, type Found, type Row } from './store'

export const folderName = (dir: string) => dir.split('/').filter(Boolean).at(-1) ?? dir
export const agentName = (id: string, agents: AgentChoice[]) =>
  chatAgent(id) ? remoteName(id) : id === 'claude' ? 'Claude Code' : agents.find((a) => a.id === id)?.name ?? id

export const searchTerms = (query: string) => query.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean)
export function searchLabel({ dir, row }: Found, agents: AgentChoice[]) {
  return [folderName(dir), row.title, row.agent, agentName(row.agent, agents), row.worktree].join(' ').normalize('NFC').toLowerCase()
}

export function matchesSession(item: Found, query: string | string[], agents: AgentChoice[] = []) {
  const terms = typeof query === 'string' ? searchTerms(query) : query
  const label = searchLabel(item, agents)
  return terms.every((q) => label.includes(q))
}

export const filters = [
  ['all', '전체'], ['waiting', '확인 필요'], ['running', '실행 중'], ['error', '오류'], ['pinned', '고정'],
] as const
export type Filter = typeof filters[number][0]
export function boardRows(all: Found[], pins: string[], query: string, agents: AgentChoice[]) {
  const pinned = new Set(pinnedRows(all, pins))
  const terms = searchTerms(query)
  const rows = terms.length ? all.filter((item) => matchesSession(item, terms, agents)) : [...all]
  const priority = (row: Row) => row.needsAnswer ? 0 : row.state === 'running' ? 1 : row.unread ? 2 : 3
  rows.sort(({ row: a }, { row: b }) => priority(a) - priority(b)
    || (b.lastModified ?? Infinity) - (a.lastModified ?? Infinity))
  return {
    all: rows,
    waiting: rows.filter(({ row }) => row.needsAnswer || row.unread),
    running: rows.filter(({ row }) => row.state === 'running'),
    error: rows.filter(({ row }) => row.state === 'error' || typeof row.opening === 'string'),
    pinned: rows.filter(item => pinned.has(item)),
  }
}

export function tabStep(keys: string[], current: string | null, delta: 1 | -1) {
  if (!keys.length) return null
  const pos = current ? keys.indexOf(current) : -1
  return keys[pos === -1 ? (delta === 1 ? 0 : keys.length - 1) : (pos + delta + keys.length) % keys.length]
}

export const templates = [
  ['구조 파악', '프로젝트의 주요 폴더, 실행 방법, 핵심 데이터 흐름을 실제 파일을 근거로 설명해 줘. 파일은 수정하지 마.'],
  ['변경 검토', '현재 Git 변경 사항을 검토하고 버그 가능성과 빠진 테스트를 중요도 순으로 정리해 줘. 관련 파일과 줄 번호를 포함하고 파일은 수정하지 마.'],
  ['오류 해결', '오류를 재현하고 원인을 찾은 뒤 최소한으로 수정해 줘. 회귀 테스트를 추가하고 실행 결과를 알려 줘.\n\n오류 내용\n'],
  ['테스트 보강', '기존 테스트 구조를 살펴보고 핵심 기능에서 누락된 경계 조건을 찾아 테스트를 추가해 줘. 관련 테스트를 실행하고 결과를 요약해 줘.'],
] as const

// 같은 저장소에서 git worktree add가 경합하지 않도록 차례로 연다.
// 중간에 하나가 실패해도 이미 준비한 탭과 나머지 CLI의 초안은 유지한다.
export async function prepareTabs(ids: string[], open: (id: string) => Promise<string>, seed: (key: string, text: string) => void, text: string) {
  const keys: string[] = []
  const failures: { id: string; error: unknown }[] = []
  for (const id of new Set(ids)) {
    try {
      const key = await open(id)
      keys.push(key)
      if (text.trim()) seed(key, text)
    } catch (error) {
      failures.push({ id, error })
    }
  }
  return { keys, failures }
}
