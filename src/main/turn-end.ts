import { redactDiagnostic } from './redact'

// 같은 SDK 결과가 여러 글을 처리하기도 한다. 식별자가 있는 결과는 실제로 기다리던
// 입력에만 연결하고, 식별자를 주지 않는 이전 CLI와 ACP는 전송 순서를 따른다.
export function answeredPrompts(sent: ReadonlySet<string>, result: { user_message_uuid?: unknown; user_message_uuids?: unknown }) {
  const ids = new Set<string>()
  const add = (id: unknown) => { if (typeof id === 'string' && id.trim()) ids.add(id) }
  add(result.user_message_uuid)
  if (Array.isArray(result.user_message_uuids)) result.user_message_uuids.slice(0, 64).forEach(add)
  if (!ids.size) {
    const first = sent.values().next()
    return first.done ? [] : [first.value]
  }
  const matched = [...ids].filter(id => sent.has(id))
  return matched.length ? matched : undefined
}

// 오류 응답의 errors가 누락되거나 배열이 아닌 경우에도 차례는 반드시 끝나야 한다.
export function resultError(msg: { errors?:unknown; result?:unknown; subtype?:unknown }): string {
  const details = Array.isArray(msg.errors) ? msg.errors.filter(s => typeof s === 'string').join('\n') : msg.errors
  const reason = [details, msg.result, msg.subtype !== 'success' && msg.subtype].find((s): s is string => typeof s === 'string' && !!s.trim())
  return reason ? redactDiagnostic(reason) : '작업 실패'
}

// 일부 CLI가 성공 JSON으로 돌려주는 중단 원인이다. 출력과 사용량은 남기되
// 이 차례의 결과로 자동 배정하거나 검토를 통과시키지 않는다. 다음 질문은 별도로 처리한다.
export function interruption(reason: unknown) {
  switch (reason) {
    case 'cancelled': return '작업을 중단했습니다.'
    case 'max_tokens': return '출력 토큰 한도에 도달해 응답이 중단되었습니다.'
    case 'max_turn_requests': return '한 차례의 모델 요청 횟수 한도에 도달했습니다.'
    case 'model_context_window_exceeded': return '대화의 컨텍스트 한도에 도달했습니다.'
    case 'refusal': return '모델이 요청을 거절해 작업을 완료하지 못했습니다.'
    case 'pause_turn': return '모델이 처리를 일시 중지했습니다. 응답이 아직 완료되지 않았습니다.'
  }
}
