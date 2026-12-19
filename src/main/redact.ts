// 일반적인 API 키와 인증 헤더를 오류 및 대화 보조 사본에서 가린다.
export function redactCredentials(text: string) {
  return text
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{24,}|github_pat_[\w]{20,}|AKIA[A-Z0-9]{16})\b/g, '••••')
    .replace(/(\bBearer\s+|\b(?:[\w-]{0,48}(?:api[-_]?key|auth[-_]?token|access[-_]?token))["']?\s*[:=]\s*["']?)([\w.+/=-]{8,})/gi, '$1••••')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '••••')
}
