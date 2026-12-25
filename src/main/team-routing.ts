import { realpathSync } from 'node:fs'
import { z } from 'zod'
import { MAX_ASSIGNMENTS, WORKERS, prerequisites, writePaths, type Assignment, type TeamBoard } from '../shared/desk'

const relative = z.string().trim().min(1).max(260).transform(s => s.replace(/\/$/, '')).refine(s =>
  s === '.' || (!/[\x00-\x1f\\:*?"<>|]/.test(s) && s.split('/').every(part => !!part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')))
// 일부 CLI는 상대 경로를 요청해도 사용자 메시지 뒤에 붙은 현재 폴더를 그대로 돌려준다.
// 접두사가 정확히 일치할 때만 벗긴다. .., 다른 폴더, 이중 구분자는 기존 검사에서 거절한다.
function localScope(workspace?: string) {
  if (!workspace?.startsWith('/') || workspace === '/') return relative
  const base = workspace.replace(/\/$/, '')
  let canonical: string | undefined
  function from(root: string, value: string) {
    if (!root || root === '/') return
    if (value === root || value === root + '/') return '.'
    if (value.startsWith(root + '/')) return value.slice(root.length + 1)
  }
  return z.string().trim().transform(value => {
    if (value.startsWith('./')) return value.slice(2) || '.'
    if (!value.startsWith('/')) return value
    const direct = from(base,value)
    if (direct !== undefined) return direct
    // macOS의 /var와 /private/var처럼 CLI가 원본 폴더를 보고할 수 있다.
    // 사용자가 열어 둔 폴더만 확인하고, 모델이 적은 경로를 파일시스템에서 찾지 않는다.
    if (canonical === undefined) {
      try { canonical = realpathSync(base) } catch { canonical = '' }
    }
    return from(canonical,value) ?? value
  }).pipe(relative)
}

const paths = (workspace?: string) => z.array(localScope(workspace)).min(1).max(24)
const plan = (workspace?: string) => z.object({
  tasks: z.array(z.object({
    kind: z.enum(['worker', 'front', 'heavy', 'writer']),
    title: z.string().trim().min(1).max(100),
    task: z.string().trim().min(1).max(2000),
    scope: paths(workspace),
    writes: paths(workspace).optional(),
    after: z.array(z.number().int().positive()).max(MAX_ASSIGNMENTS).default([]),
  })).min(1).max(MAX_ASSIGNMENTS),
})

export const parallelAdvice = [
  '독립 작업은 동시에 시작하도록 after를 비우세요. 앞 작업의 완료 결과가 꼭 필요할 때만 after에 번호(1부터)를 넣으세요.',
  '구현은 담당자마다 실제로 수정할 파일을 나누고 scope 안의 프로젝트 상대 경로를 writes 배열에 적으세요. 같이 읽는 파일은 빼세요. 공통 규격은 task에 미리 합의해 적고 같은 파일의 수정은 한 명에게 맡기세요.',
  '수정 대상을 아직 모르면 writes를 생략하세요. 조사에는 writes를 쓰지 마세요.',
].join(' ')

export function delegationPrompt(parallel: number, inspect = false) {
  if (inspect) return [
    '조사 전용 작업을 배정하세요. 파일 수정, 명령 실행, 별도 위임을 하지 마세요. 담당자는 읽기와 검색으로 근거를 수집하고 이후 별도 담당자가 교차 검토합니다.',
    `1~${MAX_ASSIGNMENTS}개 작업, 동시 최대 ${parallel}명입니다. kind는 worker(일반), front(화면), heavy(상태·성능), writer(문서)입니다.`,
    'scope는 조사할 프로젝트 상대 경로 배열입니다. 모르면 ["."]을 사용하세요. 같은 경로도 동시에 조사할 수 있습니다. 앞 결과가 꼭 필요한 경우에만 after에 앞 작업 번호(1부터)를 넣으세요.',
    '각 담당자가 독립적으로 확인할 질문과 근거를 적고 다음 형태로 JSON만 답하세요.',
    '{"tasks":[{"kind":"worker","title":"조사 항목","task":"원인과 근거 확인","scope":["."],"after":[]}]}',
  ].join('\n')
  return [
    '당신은 이 세션의 리드입니다. 사용자의 목표와 작업 폴더를 조사하고, 구현 전에 작업별 담당 범위와 완료 조건을 정하세요. 직접 수정하거나 다른 도구로 위임하지 마세요.',
    `작업은 1~${MAX_ASSIGNMENTS}개로 나누며 최대 ${parallel}개가 동시에 실행됩니다. 작은 요청은 한 명으로 충분합니다. 공통 인터페이스와 의존 관계를 명시하세요.`,
    'kind는 일반 구현·테스트 작성 worker, UI front, 고난도 상태·동시성·원인 분석 heavy, 문서·카피 writer 중에서 고릅니다. 검토와 검증은 WWG가 별도 실행합니다.',
    'scope는 담당할 파일이나 폴더의 프로젝트 상대 경로 배열입니다. 와일드카드는 금지하며 범위가 불확실하면 ["."]을 사용하세요.',
    parallelAdvice,
    'task는 독립 세션에서 실행할 수 있게 구체적으로 쓰세요. 최종 답변은 아래 형태의 JSON 하나로 작성하세요.',
    '{"tasks":[{"kind":"worker","title":"모델 수정","task":"목록을 최신순으로 정렬한 뒤 검증","scope":["src"],"writes":["src/model.ts"]},{"kind":"front","title":"화면 연결","task":"목록 순서를 유지해 표시하고 검증","scope":["src"],"writes":["src/ui.tsx"]}]}',
  ].join('\n')
}

export function overlaps(a: string, b: string) {
  const left = a.normalize('NFC').toLowerCase()
  const right = b.normalize('NFC').toLowerCase()
  return left === '.' || right === '.' || left === right || left.startsWith(right + '/') || right.startsWith(left + '/')
}

const internal = (s: string) => /^(?:wwg-library|wwg_ticket)$/i.test(s) || /<\/?wwg-library>|\bwwg_team_[a-f0-9]{16}\b/i.test(s)
const withinScope = (scope: string[], writes: string[]) => writes.every(path =>
  !internal(path) && scope.some(parent => parent === '.' || path === parent || path.startsWith(parent + '/')))
const conflict = (a: Assignment, b: Assignment) => writePaths(a).some(left => writePaths(b).some(right => overlaps(left,right)))

// 범위를 좁힐 때는 WWG가 추가한 충돌만 다시 계산한다. 리드가 명시한 의존 관계는 풀지 않는다.
function updateConflicts(tasks: Assignment[]) {
  for (const item of tasks) {
    const required = prerequisites(item)
    const blocked = tasks.filter(t => t.id < item.id && !required.includes(t.id) && conflict(t,item)).map(t => t.id)
    item.after = [...required, ...blocked]
    if (blocked.length) item.conflicts = blocked
    else delete item.conflicts
  }
}

// 보조 조사 결과는 원래 배정 안에서 경로만 좁힐 수 있다. 파싱 실패 시 기존 순서를 유지한다.
export function narrowWrites(board: TeamBoard, item: Assignment, answer: string, workspace?: string) {
  if (answer.length > 16000 || board.inspect || item.writes) return false
  try {
    const raw = answer.trim().replace(/^```(?:json)?\s*/i,'').replace(/```$/,'')
    const { writes } = z.strictObject({ writes: paths(workspace) }).parse(JSON.parse(raw))
    if (!withinScope(item.scope,writes)) return false
    item.writes = writes
    updateConflicts(board.tasks)
    return true
  } catch { return false }
}

// 리드가 모델, 실행 경로, 동시 실행 수를 지시해도 반영하지 않는다.
// 파일 범위는 배정과 충돌 회피용이다. 실제 쓰기 권한은 각 CLI에서 따로 확인한다.
export function readBoard(text: string, parallel: number, inspect = false, workspace?: string): TeamBoard {
  const tasks: Assignment[] = []
  try {
    const from = text.indexOf('{')
    const parsed = plan(workspace).parse(JSON.parse(text.slice(from, text.lastIndexOf('}') + 1)))
    for (const item of parsed.tasks) {
      // 모델이 지시문을 작업으로 되읽으면 복사한 태그나 번호를 하위 CLI에 전송하지 않는다.
      const fields = [item.title,item.task,...item.scope]
      if (fields.some(internal) ||
          (item.title === '작업명' && item.task === '목표와 검증 기준')) throw new Error('배정 지시문이 그대로 반환됐습니다.')
      if (item.writes && (inspect || !withinScope(item.scope,item.writes))) throw new Error('잘못된 수정 범위')
      // 프로젝트 전체를 다시 적은 경우에는 아직 수정할 파일을 알 수 없다.
      if (item.writes?.includes('.')) delete item.writes
      if (item.after.some(n => n > tasks.length)) throw new Error('잘못된 선행 작업')
      tasks.push({ ...item, id: tasks.length + 1, after: [...new Set(item.after)] })
    }
    if (!inspect) updateConflicts(tasks)
    return { parallel, tasks, ...(inspect && { inspect: true }) }
  } catch {
    if (inspect) return { parallel, inspect, notice: '조사 범위를 확인할 수 없습니다.', tasks: [] }
    return { parallel, notice: '계획에서 독립된 작업 범위를 확인할 수 없어 워커 한 명에게 전체 작업을 맡겼습니다.',
      tasks: [{ id: 1, kind: 'worker', title: '전체 작업', task: '리드의 계획과 목표를 확인한 뒤 구현하고 검증하세요.', scope: ['.'], after: [] }] }
  }
}

export const taskLabel = (t: Assignment) => '#' + t.id + ' ' + WORKERS[t.kind] + ' · ' + t.title
export const taskSummary = (board: TeamBoard) => board.tasks.map(t => {
  const required = prerequisites(t)
  return taskLabel(t) + ' · ' + writePaths(t).join(', ') + (required.length ? ' · 선행 ' + required.join(', ') : '') +
    (t.conflicts?.length ? ' · 수정 범위 겹침 ' + t.conflicts.join(', ') : '') + '\n' + t.task
}).join('\n\n')

// 빈자리가 있는데 넓은 범위가 겹칠 때만, 해당 담당자들이 읽기 전용으로 수정 대상을 좁힌다.
// 같은 단일 파일을 고치는 작업이나 명시한 선행 결과를 기다리는 작업에는 추가 요청을 보내지 않는다.
function scopeCandidate(waiting: Assignment[], pending: Set<number>, checked: Set<number>) {
  const eligible = waiting.filter(t => prerequisites(t).every(id => !pending.has(id)))
  const ambiguous = (t: Assignment) => !t.writes && !checked.has(t.id) &&
    (t.scope.length > 1 || !/\.[^./]+$/.test(t.scope[0]))
  for (const item of eligible) {
    for (const id of item.conflicts ?? []) {
      if (!pending.has(id)) continue
      const other = eligible.find(t => t.id === id)
      if (other && ambiguous(other)) return other
      if (ambiguous(item)) return item
    }
  }
}

type RunTask = (t: Assignment) => Promise<void>
// 조사와 구현이 같은 자리를 쓴다. 전체 조사 종료를 기다리지 않고 준비된 구현부터 시작한다.
export async function dispatchTasks(board: TeamBoard, selected: Assignment[], run: RunTask, prepare?: RunTask) {
  const active = new Map<number, Promise<number>>()
  const pending = new Set(selected.map(t => t.id))
  const checked = new Set<number>()
  let failure: { error: unknown } | undefined
  const execute = async (task: Assignment, action: RunTask) => {
    try { await action(task) }
    catch (error) { failure ??= { error } }
    return task.id
  }
  const preparing = new Set<number>()
  while (pending.size) {
    while (!failure && active.size < board.parallel) {
      const waiting = selected.filter(t => pending.has(t.id) && !active.has(t.id))
      const ready = waiting.filter(t => t.after.every(n => !pending.has(n)))
      const probe = prepare && board.parallel > 1 && ready.length < board.parallel - active.size
        ? scopeCandidate(waiting, pending, checked) : undefined
      if (probe && prepare) {
        checked.add(probe.id)
        preparing.add(probe.id)
        active.set(probe.id, execute(probe,prepare))
      } else if (ready.length) {
        const task = ready[0]
        active.set(task.id, execute(task,run))
      } else break
    }
    if (!active.size) throw new Error('선행 작업 순서를 확인할 수 없습니다.')
    const id = await Promise.race(active.values())
    // 같은 이벤트 루프에서 성공이 먼저 도착했어도 동료의 실패를 무시하면 안 된다.
    if (failure) throw failure.error
    active.delete(id)
    if (!preparing.delete(id)) pending.delete(id)
  }
}

export function repairTasks(board: TeamBoard, answers: string[]) {
  const ids = new Set<number>()
  for (const answer of answers) {
    const mark = answer.split(/\r?\n/).find(line => /^WWG_FIX:\s*\d+(?:\s*,\s*\d+)*\s*$/.test(line))
    if (!mark) return board.tasks
    for (const n of mark.slice('WWG_FIX:'.length).split(',').map(Number)) {
      if (!board.tasks.some(t => t.id === n)) return board.tasks
      ids.add(n)
    }
  }
  return board.tasks.filter(t => ids.has(t.id))
}
