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
