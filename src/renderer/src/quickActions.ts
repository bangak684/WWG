const actions = [
  ['inbox', '작업함', '승인 · 질문 · 전송 대기 · 세션 초안'],
  ['subagents', '하위 에이전트', '역할과 지침 편집'],
  ['desk', '대화에서 작업 나누기', '역할 조합 · 새 작업 · 병렬 작업'],
  ['results', '작업 기록', '진행 · 결과 · 파일'],
  ['desktop', 'ChatGPT 앱 연결', '설정 · 로컬 MCP'],
  ['appChat', 'ChatGPT 앱 새 세션', '대화 · 첨부'],
  ['history', '하위 세션 기록', '작업함 · 하위 에이전트 대화 열기'],
  ['providers', '하네스 관리', '사용 CLI 관리 · 설치 검색 · 추가 · 선택 업데이트 · 삭제 · 일괄 연결 확인 · 계정 및 API 키'],
  ['update', '앱 업데이트', 'WWG · 정규, 테스트, Git 소스 업데이트 확인'],
  ['models', '모델', '표시할 모델 선택'],
  ['compact', '자동 압축', '컨텍스트 · 400k'],
  ['multi', '여러 세션', '파일 복원 · 잠자기 · 알림 · 자동 보관'],
  ['diagnostics', '오류 기록', '문제 확인'],
  ['archive', '보관함', '세션 복원'],
  ['usage', '사용량', '토큰 · 구독 한도'],
  ['look', '모양', '테마 · 밝기'],
  ['keys', '단축키', '키보드'],
  ['home', '작업 공간', '프로젝트'],
] as const
export type QuickAction = typeof actions[number][0]
export function quickActions(query: string) {
  const terms = query.toLowerCase().normalize('NFC').trim().split(/\s+/)
  return actions.filter((a) => terms.every((word) => a.join(' ').toLowerCase().includes(word)))
}
