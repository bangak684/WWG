// Claude는 SDK가 알려 준 출처를 확인한다. ACP 서버 이름은 실행마다 새로 발급한다.
export const TEAM_SERVER = 'wwg_team'
export const TEAM_TOOL = 'delegate'
export const TEAM_NAME = 'mcp__' + TEAM_SERVER + '__' + TEAM_TOOL
const server = (v: unknown) => typeof v === 'string' && /^wwg_team_[0-9a-f]{12}$/.test(v)

// 이 두 판별 함수는 기록의 용도를 구분한다. 도구 허용 여부는 각 연결이 따로 확인한다.
export function teamCall(v: unknown) {
  const call = v as { server?: unknown; tool?: unknown; arguments?: unknown } | undefined
  return server(call?.server) && call?.tool === TEAM_TOOL && !!call?.arguments
}

export function teamReview(v: unknown) {
  const action = (v as { action?: { type?: unknown; server?: unknown; toolName?: unknown } } | undefined)?.action
  return action?.type === 'mcpToolCall' && server(action.server) && action.toolName === TEAM_TOOL
}
