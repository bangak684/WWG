import { MAX_WORKERS, WORKERS, type Role, type TeamBoard, type TeamInput } from './desk'
import type { SessionView } from './types'

export const routeLabels = {
  build: WORKERS.worker, front: WORKERS.front, heavy: WORKERS.heavy, writer: WORKERS.writer,
  review: '리뷰어', test: '테스터', advisor: '어드바이저', fallback: '한도 초과 시 대체',
}
export type RouteSlot = keyof typeof routeLabels
export type TeamSettings = {
  parallel: number; limit: number; advisor: boolean; backup: boolean
  overrides: Partial<Record<RouteSlot, Role>>
}
export const DEFAULT_TEAM: TeamSettings = { parallel: 2, limit: 1, advisor: false, backup: false, overrides: {} }
const line = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && !/[\0\r\n]/.test(value)
export function validRoute(value: unknown): value is Role {
  if (!value || typeof value !== 'object') return false
  const r = value as Partial<Role>
  return typeof r.id === 'string' && /^[a-z0-9-]{1,64}$/.test(r.id) &&
    line(r.agent,180) && !!r.agent.trim() && line(r.model,180) && line(r.effort,32) &&
    line(r.name,48) && !!r.name.trim() && typeof r.instructions === 'string' &&
    r.instructions.length <= 4000 && !!r.instructions.trim()
}

// 이전 버전에서 비어 있는 채로 저장한 역할 하나 때문에 모든 채팅 전송이 막히지 않게 한다.
// IPC에서 다시 엄격하게 검사하며 알 수 없는 설정을 전달하지 않는다.
export function restoredTeams(saved: TeamSettings): TeamSettings {
  const overrides: TeamSettings['overrides'] = {}
  for (const slot of Object.keys(routeLabels) as RouteSlot[]) {
    const r = saved.overrides?.[slot]
    if (!validRoute(r)) continue
    const { id,name,instructions,agent,model,effort } = r
    overrides[slot] = { id,name,instructions,agent,model,effort }
  }
  const { parallel,limit,advisor,backup } = saved
  return {
    parallel:Number.isInteger(parallel) && parallel >= 1 && parallel <= MAX_WORKERS ? parallel : DEFAULT_TEAM.parallel,
    limit:Number.isInteger(limit) && limit >= 0 && limit <= 2 ? limit : DEFAULT_TEAM.limit,
    advisor:advisor === true, backup:backup === true, overrides,
  }
}

const routeAdvice: Record<RouteSlot, string> = {
  build: '담당 범위를 구현하고 검증 결과를 보고하세요.',
  front: '화면과 사용자 흐름을 구현하고 접근성, 반응형 배치와 예외 상태를 확인하세요.',
  heavy: '복잡한 상태와 의존성을 분석하고 근거에 따라 구현한 뒤 경계 조건을 검증하세요.',
  writer: '기존 문체와 용어를 지켜 문서 또는 화면 문구를 작성하고 실제 동작과 대조하세요.',
  review: '파일을 수정하지 말고 결함과 회귀 가능성을 파일 위치, 재현 조건과 함께 보고하세요.',
  test: '구현을 변경하지 말고 요구사항과 경계 조건을 직접 테스트하고 결과를 보고하세요.',
  advisor: '구현 전에 계획의 누락과 위험을 검토하세요. 파일을 수정하지 마세요.',
  fallback: '기존 담당자의 지침을 사용합니다.',
}

type Leader = Pick<SessionView, 'key' | 'agent' | 'model' | 'effort'>
// 사용자가 역할별 경로를 직접 고른 경우에만 다른 CLI에 목표를 보낸다.
export function routeRole(view: Leader, overrides: TeamSettings['overrides'], slot: RouteSlot): Role {
  const r = overrides[slot]
  return {
    id: 'route-' + slot, name: r?.name ?? routeLabels[slot], instructions: r?.instructions ?? routeAdvice[slot],
    agent: r?.agent ?? view.agent, model: r?.model ?? view.model ?? '', effort: r?.effort ?? view.effort ?? '',
  }
}

export function leadRequest(view: Leader, prompt: string, settings: TeamSettings, board?: TeamBoard): TeamInput {
  const { parallel, limit, overrides, advisor, backup } = settings
  // 이미 배정된 요청은 쓰지 않는 역할의 CLI가 꺼져 있어도 진행한다.
  // 실제로 필요한 역할의 경로는 바꾸지 않는다. 사용할 수 없는 경우 시작 전에 알린다.
  const used = new Set<RouteSlot>(['review', 'advisor', 'fallback'])
  if (!board?.inspect) used.add('test')
  for (const task of board?.tasks ?? []) used.add(task.kind === 'worker' ? 'build' : task.kind)
  const role = (slot: RouteSlot) => routeRole(view, !board || used.has(slot) ? overrides : {}, slot)
  const roles = { build: role('build'), review: role('review'), test: role('test') }
  const { agent, model, effort } = role('fallback')
  return {
    key: view.key, prompt, limit, roles, build: roles.build.id, review: roles.review.id, test: roles.test.id,
    routing: {
      parallel, front: role('front'), heavy: role('heavy'), writer: role('writer'),
      ...(advisor && { advisor: role('advisor') }), ...(backup && { fallback: { agent, model, effort } }),
    },
  }
}

export function mayDelegate(view: Pick<SessionView, 'subagent' | 'teamId' | 'permissionMode' | 'turnPermissionMode'>) {
  return !view.subagent && !view.teamId &&
    ![view.permissionMode, view.turnPermissionMode].some(mode => mode === 'plan' || mode === 'readOnly')
}
