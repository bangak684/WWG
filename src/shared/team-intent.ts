// 인용문이나 파일 예제에 든 지시를 현재 사용자의 실행 조건으로 해석하지 않는다.
export const outsideQuotes = (s: string) => s.replace(/```[\s\S]*?```|`[^`\n]*`|“[^”]*”|‘[^’]*’|"[^"\n]*"|^>.*$/gm,' ')

// "목록을 읽어 줘"와 "고친 뒤 목록을 보여 줘"를 구분한다. 단순 조회는 직접 처리하고,
// 서로 다른 영역을 확인한다면 위임하더라도 읽기 전용 조사에 한정한다.
const changes = /고쳐|고치고|고친\s*(?:후|뒤|다음)|바꿔|바꾸고|만들어|만들고|만든\s*(?:후|뒤)|지워|지우고|넣어|넣고|(?:저장|기록|내보내기|생성|수정|변경|구현|추가|삭제|작성|편집|반영|적용|개선|해결|실행|배포|도입|교체|설치|리팩터링|리팩토링|최적화)(?:해|하[고여]|한\s*(?:후|뒤|다음)|\s*(?:후|및|부터|다음|완료))/
const englishChange = /(?:^|[.!?,;]\s*|\b(?:and|then|also|to)\s+)(?:please\s+)?(?:apply|change|update|write|save|implement|fix|edit|add|make|build|run|create|remove|delete|refactor|test|deploy|replace|modify|patch|install)\b/im
const lookup = /(?:읽어|나열해|조회해|찾아봐|찾아|보여|알려|말해|확인해|찾아내)(?:\s*(?:줘요?|주라|주세요|줄래요?|주실래요|봐요?|보세요|주시겠어요|주겠어))?[.?!？~\s]*$/
const lookupEn = /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?(?:read|list|look up|show me|tell me|find|summari[sz]e)\b/i

function readRequest(s: string) {
  if (changes.test(s) || englishChange.test(s)) return false
  if (lookupEn.test(s)) return true
  return lookup.test(s) && (/(?:읽어|나열해|조회해)/.test(s) ||
    /(?:파일명|이름|함수명|변수명|버전|위치|경로|값|목록|파일(?:의)?\s*내용|개수|명령어|원인|근거|문제점|차이|이유|내역|구조|설정값|사용법|오류|로그|동작|상태)/.test(s))
}

// 여러 파일이나 명시적 협업 요청은 AI가 나눌지 판단하도록 남겨 둔다.
export function singleLookup(s: string) {
  if (s.length > 120 || /[\n,]|(?:여러|전부|모두|양쪽|각각|서로|저장소|프로젝트|폴더|전체|마다|파일들|각\s*파일|두\s*(?:파일|개|곳)|(?:과|와)\s+)|\b(?:and|both|two|several|multiple|all|files|folder|repo|project)\b/i.test(s)) return false
  return readRequest(s) && /(?:이\s*파일|파일명|함수명|이름|경로|버전|현재\s*설정값|명령어|파일\s*내용|위치|설치\s*경로|변수명)|\b(?:name|names|version|path|filename|this file|contents)\b/i.test(s)
}

// "수정 방법을 알려 줘"와 "파일을 수정하고 방법을 알려 줘"를 구분한다.
// 이 판별은 배정 범위를 좁힐 때만 사용한다. 구현을 선택하거나 권한을 부여하지 않는다.
function asksForAdvice(s: string) {
  const explanation = /(?:방법|절차|방향|계획|방안|개선안|대안)(?:을|를|만|부터)?\s*(?:알려|설명해|제안해|추천해|정리해|보여)(?:\s*(?:줘|주라|주세요|줄래|주시겠어요|봐))?[.?!~\s]*$/.test(s)
  const review = /(?:조사|비교|검토|분석|진단|리뷰|설명)해(?:\s*(?:줘요?|주세요|주라|주실래요|주시겠어요|줄래요?|봐요?|보세요))?[.?!~\s]*$/.test(s)
  if (explanation || review) {
    if (!changes.test(s)) return true
  }
  return /^(?:please\s+)?(?:how (?:do|can|should|would) (?:i|we)|(?:(?:can|could|would) you )?(?:review|inspect|compare|analyze|analyse|investigate|(?:explain|describe|tell me|show me) how (?:to|i (?:can|could|should))))\b[^.!?\n]*[?!.]?\s*$/i.test(s) &&
    !/\b(?:then|and|also) (?:please )?(?:apply|change|update|write|implement|fix|edit|add|make|build|run|create|remove|delete|refactor|test|deploy)\b/i.test(s)
}

// 명시적인 변경 금지는 리드와 작업 실행기에서 모두 적용한다. 이 함수의 false는 쓰기 권한이 아니다.
export function inspectionOnly(prompt: string) {
  const s = outsideQuotes(prompt.trim()).trim()
  if (/읽기\s*전용(?:으로|[\s.,!?]*$)/.test(s)) return true
  if (/(?:수정|변경|편집|구현|쓰기|패치)(?:은|는|을|를|도)?\s*(?:아직\s*|일단\s*|절대\s*)?(?:금지|없이|보류|나중에|하지(?:는|도)?\s*(?:마|말))/.test(s)) return true
  if (/(?:조사|검토|분석|확인|비교|점검|진단|설계|리뷰|계획|검증|설명|제안)만\s*(?!하지(?:는)?\s*(?:마|말)|하고\s*(?:끝내|멈추)지\s*(?:마|말))(?:해|하|진행|세워|알려|보여|부탁|[.,!?]|$)/.test(s)) return true
  if (/(?:파일|코드|소스|프로젝트|저장소)(?:은|는|을|를|에)?\s*(?:직접\s*|아직\s*|절대\s*)?(?:(?:손대|건드리|고치|바꾸|수정하|변경하|편집하)지(?:는|도)?\s*(?:마|말)|그대로\s*두고\s*(?:조사|확인|비교|검토|분석))/.test(s)) return true
  if (/\b(?:(?:do not|don['’]t|never) (?:edit|modify|write|change|implement|make (?:any )?changes|touch (?:the |any )?(?:code|files|repository))|without (?:editing|modifying|making (?:any )?changes)|(?:review|investigate|analyze|plan|inspect|audit) only|no (?:code |file )?(?:edits|changes|modifications)|read[- ]only (?:review|inspection|analysis|audit))\b/i.test(s)) return true
  return readRequest(s) || asksForAdvice(s)
}
