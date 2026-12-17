import { DESKTOP, ended, MAX_JOBS, STATUSES, type Job, type Role, type JobInput, type DeskFile } from '../../shared/desk'
export type Draft = Omit<JobInput, 'files'> & { files: DeskFile[] }
export type Team = { name: string; ids: string[] }
export type JobFilter = 'all' | 'active' | 'waiting' | 'failed' | 'done'
export function jobFilter(j: Job, filter: JobFilter, search: string) {
  const result = filter === 'all' || (filter === 'active' ? !ended(j.status) :
    filter === 'failed' ? ['failed','stale'].includes(j.status) : filter === 'done' ? ended(j.status) : j.status === filter)
  if (!result) return false
  const data = [j.agent, j.dir, j.prompt, j.roleName, j.answer, j.error, ...j.artifacts.map((a) => a.name)].join(' ').normalize('NFC').toLowerCase()
  return search.normalize('NFC').trim().toLowerCase().split(/\s+/).every((word) => data.includes(word))
}
export function batchSummary(batch: Job[]) {
  return batch.map((j, i) => [
    '## ' + (i + 1) + '. ' + [j.roleName, j.agent, STATUSES[j.status]].filter(Boolean).join(' · '),
    j.prompt, j.answer || j.error || j.updates.at(-1)?.text,
    j.artifacts.length ? '결과 파일  ' + j.artifacts.map((a) => a.name).join(', ') : '',
  ].filter(Boolean).join('\n\n')).join('\n\n---\n\n')
}
export function teamDrafts(team: Team, roles: Role[], agents: string[], prompt: string, worktree: boolean): Draft[] {
  if (!Array.isArray(team.ids) || !team.ids.length || team.ids.length > MAX_JOBS) throw new Error('역할을 1~6개 선택하세요.')
  return team.ids.map((id) => {
    const role = roles.find((r) => r.id === id)
    if (!role || !agents.includes(role.agent)) throw new Error('역할이나 CLI가 비활성 상태입니다. 설정에서 확인하세요.')
    return { role: id, agent: role.agent, model: role.model, effort: role.effort, prompt, files: [], worktree, environment: '' }
  })
}
export function batchDraft(rows: Draft[], project: string, missingFiles = false) {
  if (!rows.some((r) => r.prompt.trim() || r.role || r.files.length || r.model || r.effort)) return ''
  return JSON.stringify({ project, hadFiles: missingFiles || rows.some((r) => r.files.length > 0), rows: rows.map((r) => ({ ...r, files: [] })) })
}
export function readBatch(value?: string): { rows: Draft[]; project: string; hadFiles: boolean } | undefined {
  if (!value) return
  try {
    const { rows, project, hadFiles } = JSON.parse(value)
    if (typeof project === 'string' && Array.isArray(rows) && rows.length && rows.length <= MAX_JOBS &&
      rows.every((r) => r && typeof r === 'object' && typeof r.worktree === 'boolean' &&
        [r.agent, r.prompt, r.model, r.effort, r.environment].every((v) => typeof v === 'string') &&
        Array.isArray(r.files) && !r.files.length)) {
      // 사라진 수신처의 초안을 다른 에이전트에 자동으로 넘기지 않는다.
      const restored = rows.map((row: Draft) => row.agent.startsWith('@') && row.agent !== DESKTOP
        ? { ...row, agent: '', role: undefined, model: '', effort: '', environment: '', worktree: false }
        : row)
      return { rows: restored, project, hadFiles: !!hadFiles }
    }
  } catch {}
}

export function chatUnread(j: Job, seen = 0) {
  return (j.status === 'done' || j.status === 'failed' || j.status === 'stale') && j.updated > seen
}
export function chatTranscript(turns: Job[]) {
  return [...turns].reverse().map((j) => {
    const name = j.agent === '@image' ? 'GPT 이미지' : j.agent === DESKTOP ? 'ChatGPT' : j.agent
    const say = (speaker: string, text: string) => '### ' + speaker + '\n\n' + text
    return [say('나', j.prompt),
      ...j.updates.filter((u) => ['extra', 'question', 'answer'].includes(u.kind))
        .map((u) => say(u.kind === 'question' ? name : '나', u.text)),
      j.answer || j.error ? say(name, j.answer || j.error) : '',
      ...j.artifacts.map((a) => '첨부 · ' + a.name),
    ].filter(Boolean).join('\n\n')
  }).join('\n\n')
}
