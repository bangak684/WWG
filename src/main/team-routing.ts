import { realpathSync } from 'node:fs'
import { z } from 'zod'
import { MAX_ASSIGNMENTS, WORKERS, type Assignment, type TeamBoard } from '../shared/desk'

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

const plan = (workspace?: string) => z.object({
  tasks: z.array(z.object({
    kind: z.enum(['worker', 'front', 'heavy', 'writer']),
    title: z.string().trim().min(1).max(100),
    task: z.string().trim().min(1).max(2000),
    scope: z.array(localScope(workspace)).min(1).max(24),
    after: z.array(z.number().int().positive()).max(MAX_ASSIGNMENTS).default([]),
  })).min(1).max(MAX_ASSIGNMENTS),
})

export function delegationPrompt(parallel: number, inspect = false) {
  if (inspect) return [
    '조사 전용 작업을 배정하세요. 파일 수정, 명령 실행, 별도 위임을 하지 마세요. 담당자는 읽기와 검색으로 근거를 수집하고 이후 별도 담당자가 교차 검토합니다.',
    `1~${MAX_ASSIGNMENTS}개 작업, 동시 최대 ${parallel}명입니다. kind는 worker(일반), front(화면), heavy(상태·성능), writer(문서)입니다.`,
    'scope는 조사할 프로젝트 상대 경로 배열입니다. 모르면 ["."]을 사용하며 after에는 먼저 끝날 앞 작업 번호(1부터)를 넣으세요.',
    '각 담당자가 독립적으로 확인할 질문과 근거를 적고 다음 형태로 JSON만 답하세요.',
    '{"tasks":[{"kind":"worker","title":"조사 항목","task":"원인과 근거 확인","scope":["."],"after":[]}]}',
  ].join('\n')
  return [
    '당신은 이 세션의 리드입니다. 사용자의 목표와 작업 폴더를 조사하고, 구현 전에 작업별 담당 범위와 완료 조건을 정하세요. 직접 수정하거나 다른 도구로 위임하지 마세요.',
    `작업은 1~${MAX_ASSIGNMENTS}개로 나누며 최대 ${parallel}개가 동시에 실행됩니다. 작은 요청은 한 명으로 충분합니다. 공통 인터페이스와 의존 관계를 명시하세요.`,
    'kind는 일반 구현·테스트 작성 worker, UI front, 고난도 상태·동시성·원인 분석 heavy, 문서·카피 writer 중에서 고릅니다. 검토와 검증은 WWG가 별도 실행합니다.',
    '배열 순서가 1부터 시작하는 번호입니다. after에는 먼저 끝나야 하는 앞 작업의 번호만 넣으세요. scope는 수정할 파일이나 폴더의 프로젝트 상대 경로입니다. 와일드카드는 금지하며 범위가 불확실하면 ["."]을 사용하세요.',
    'task는 독립 세션에서 실행할 수 있게 구체적으로 쓰세요. 최종 답변은 아래 형태의 JSON 하나로 작성하세요.',
    '{"tasks":[{"kind":"worker","title":"모델 수정","task":"요구사항에 맞게 수정한 뒤 검증","scope":["src/model.ts"],"after":[]},{"kind":"front","title":"화면 연결","task":"수정한 모델을 화면에 연결하고 검증","scope":["src/ui"],"after":[1]}]}',
  ].join('\n')
}

export function overlaps(a: string, b: string) {
  const left = a.normalize('NFC').toLowerCase()
  const right = b.normalize('NFC').toLowerCase()
  return left === '.' || right === '.' || left === right || left.startsWith(right + '/') || right.startsWith(left + '/')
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
      if (fields.some(s => /^(?:wwg-library|wwg_ticket)$/i.test(s) || /<\/?wwg-library>|\bwwg_team_[a-f0-9]{16}\b/i.test(s)) ||
          (item.title === '작업명' && item.task === '목표와 검증 기준')) throw new Error('배정 지시문이 그대로 반환됐습니다.')
      if (item.after.some(n => n > tasks.length)) throw new Error('잘못된 선행 작업')
      const after = new Set(item.after)
      // 같은 파일을 읽기만 하는 조사는 나란히 수행할 수 있다. 명시한 의존 관계는 유지한다.
      if (!inspect) for (const prev of tasks) {
        if (prev.scope.some(a => item.scope.some(b => overlaps(a, b)))) after.add(prev.id)
      }
      tasks.push({ ...item, id: tasks.length + 1, after: [...after] })
    }
    return { parallel, tasks, ...(inspect && { inspect: true }) }
  } catch {
    if (inspect) return { parallel, inspect, notice: '조사 범위를 확인할 수 없습니다.', tasks: [] }
    return { parallel, notice: '계획에서 독립된 작업 범위를 확인할 수 없어 워커 한 명에게 전체 작업을 맡겼습니다.',
      tasks: [{ id: 1, kind: 'worker', title: '전체 작업', task: '리드의 계획과 목표를 확인한 뒤 구현하고 검증하세요.', scope: ['.'], after: [] }] }
  }
}

export const taskLabel = (t: Assignment) => '#' + t.id + ' ' + WORKERS[t.kind] + ' · ' + t.title
export const taskSummary = (board: TeamBoard) => board.tasks.map(t =>
  taskLabel(t) + ' · ' + t.scope.join(', ') + (t.after.length ? ' · 선행 ' + t.after.join(', ') : '') + '\n' + t.task).join('\n\n')

// 의존성이 풀리는 대로 다음 작업을 넣는다. 한 작업이 실패하면 대기 중인 작업은 시작하지 않는다.
export async function dispatchTasks(board: TeamBoard, selected: Assignment[], run: (t: Assignment) => Promise<void>) {
  const waiting = [...selected]
  const active = new Map<number, Promise<number>>()
  const pending = new Set(selected.map(t => t.id))
  let failure: { error: unknown } | undefined
  const execute = async (task: Assignment) => {
    try { await run(task) }
    catch (error) { failure ??= { error } }
    return task.id
  }
  while (pending.size) {
    while (!failure && active.size < board.parallel) {
      const i = waiting.findIndex(t => t.after.every(n => !pending.has(n)))
      if (i < 0) break
      const [task] = waiting.splice(i, 1)
      active.set(task.id, execute(task))
    }
    if (!active.size) throw new Error('선행 작업 순서를 확인할 수 없습니다.')
    const id = await Promise.race(active.values())
    // 같은 이벤트 루프에서 성공이 먼저 도착했어도 동료의 실패를 무시하면 안 된다.
    if (failure) throw failure.error
    active.delete(id)
    pending.delete(id)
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
