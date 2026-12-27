// 일반적인 API 키와 인증 헤더를 오류 및 대화 보조 사본에서 가린다.
export function redactCredentials(text: string) {
  return text
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{24,}|github_pat_[\w]{20,}|AKIA[A-Z0-9]{16})\b/g, '••••')
    .replace(/(\bBearer\s+|\b(?:[\w-]{0,48}(?:api[-_]?key|(?:auth|access|refresh|id)[-_]?token|client[-_]?secret))["']?\s*[:=]\s*["']?)([\w.%+~/=-]{8,})/gi, '$1••••')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '••••')
}

// JSON, 헤더, 환경 변수와 CLI 인자 배열을 함께 처리한다. 값이 따옴표에 싸인 경우 공백도 포함한다.
const credential = String.raw`(?:api[-_]?key|(?:auth|access|refresh|session|id)[-_]?token|client[-_]?secret|secret[-_]?access[-_]?key|access[-_]?key[-_]?id|password)`
const token = String.raw`(?:[\w-]{1,47}[-_])?token`
const secretOption = String.raw`(?:${token}|${credential})`
const secretField = String.raw`\b(?:[\w-]{0,48}${credential}|${token}|WWG_CORAL_LOCAL)["']?[ \t]*[:=][ \t]*(?:[\r\n]+[ \t]*(?=["']))?`
const authorization = String.raw`\b(?:proxy-)?authorization["']?[ \t]*[:=][ \t]*(?:(?:bearer|basic|token)[ \t]+)?`
// CLI가 오류를 한 줄로 자르면서 마지막 따옴표가 사라질 수도 있다.
const secretValue = String.raw`"(?:\\.|[^"\\\r\n])*(?:"|(?=[\r\n]|$))|'(?:\\.|[^'\\\r\n])*(?:'|(?=[\r\n]|$))|[^\s"',;&<>\]}]+`
const secretPair = new RegExp(String.raw`(${secretField}|${authorization}|--${secretOption}(?:[ \t]+|"\s*,\s*))(${secretValue})`, 'gi')

// 오류와 OS 알림에는 짧은 비밀번호나 헤더 전체가 섞일 수 있다. 대화 원문,
// 첨부 경로와 실제 CLI 입력에는 이 추가 마스킹을 적용하지 않는다.
export function redactDiagnostic(text: string) {
  return redactCredentials(text
    .replace(/((?:https?|wss?):\/\/)[^\s/"'?#]+@/gi, '$1••••@')
    .replace(/(\b[a-z][\w+.-]{0,20}:\/\/)[^:\s/"'?#]*:[^\s/"'?#]+@/gi, '$1••••@')
    .replace(/(\b(?:set-)?cookie["']?[ \t]*[:=][ \t]*)[^\r\n]*/gi, '$1••••')
    .replace(secretPair,
      (_, key: string, value: string) => key + (value.startsWith('"') ? '"••••"' : value.startsWith("'") ? "'••••'" : '••••')))
}
