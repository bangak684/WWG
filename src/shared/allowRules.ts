import type { AllowRule } from './types'

// "항상 허용" 규칙. 폴더 하나와 에이전트 하나에 묶인다.
// Claude 세션은 Claude Code가 규칙을 맞춰 보고, ACP 에이전트는 WWG가 직접 맞춰 본다.

export type RuleDraft = { toolName: string; ruleContent: string | null }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// Claude Code의 규칙 문자열: `Bash`, `Bash(npm test:*)`. 내용 안의 괄호와 역슬래시는 역슬래시로 감싼다
export function ruleString(rule: RuleDraft): string {
  if (rule.ruleContent === null) return rule.toolName
  return `${rule.toolName}(${rule.ruleContent.replace(/[\\()]/g, (c) => `\\${c}`)})`
}

// 화면에 보이는 이름. 도구 전체를 허용하는 규칙은 그렇다고 적는다
export function ruleLabel(rule: RuleDraft): string {
  if (rule.ruleContent === null) return `${rule.toolName} (모든 호출)`
  if (rule.ruleContent.startsWith('[')) {
    try {
      const parts = JSON.parse(rule.ruleContent) as unknown
      if (Array.isArray(parts)) return `${rule.toolName}(${parts.join(' ')})`
    } catch {
      // 그대로 보여 준다
    }
  }
  return `${rule.toolName}(${rule.ruleContent})`
}

export const sameRule = (a: RuleDraft, b: RuleDraft): boolean => a.toolName === b.toolName && a.ruleContent === b.ruleContent

// canUseTool이 받는 옵션 중 "항상 허용"을 정하는 데 쓰는 것
export type AskOptions = {
  suggestions?: unknown
  suppressAlwaysAllowRule?: boolean
  autoModeUnchecked?: boolean
  matchedAskRule?: unknown
}

// Claude Code가 이 요청에 붙여 준 제안 중 허용 규칙만 고른다. 모드 바꾸기나 폴더 추가는 저장하지 않는다.
// Claude Code가 "다시 묻지 않기"를 내지 말라고 했거나, 설정의 ask 규칙이 묻게 했거나, 자동 판단이 이 호출을 확인하지 못했으면 고르지 않는다.
export function draftsFromSuggestions(opts: AskOptions): RuleDraft[] {
  if (opts.suppressAlwaysAllowRule || opts.autoModeUnchecked || opts.matchedAskRule) return []
  if (!Array.isArray(opts.suggestions)) return []
  const drafts: RuleDraft[] = []
  for (const s of opts.suggestions) {
    if (!isObj(s) || s.type !== 'addRules' || s.behavior !== 'allow' || !Array.isArray(s.rules)) continue
    for (const r of s.rules) {
      if (!isObj(r) || typeof r.toolName !== 'string' || !r.toolName.trim()) continue
      // Claude Code는 빈 내용과 '*'를 도구 전체로 읽는다. 화면에도 그렇게 보이게 null로 둔다
      const draft = { toolName: r.toolName, ruleContent: typeof r.ruleContent === 'string' && r.ruleContent !== '' && r.ruleContent !== '*' ? r.ruleContent : null }
      if (!drafts.some((d) => sameRule(d, draft))) drafts.push(draft)
    }
  }
  return drafts
}

// ACP 명령의 비교용 모양. 문자열은 그대로, 문자열 목록은 JSON으로 적는다
function commandOf(input: Record<string, unknown>): string | null {
  const c = input.command
  if (typeof c === 'string' && c.trim()) return c
  if (Array.isArray(c) && c.length > 0 && c.every((x) => typeof x === 'string')) return JSON.stringify(c)
  return null
}

// ACP 도구 종류를 바꾼 이름(acp.ts의 KIND_NAME) 중 규칙으로 저장할 수 있는 것
const ACP_WHOLE_TOOLS = new Set(['Read', 'Edit', 'Grep', 'WebFetch'])

// ACP 에이전트의 요청으로 만들 규칙. 명령은 똑같은 명령만, 나머지는 이 폴더에서 그 종류의 도구 전체다.
// 무슨 도구인지 모르는 요청(이름이 '도구')이나 명령을 알 수 없는 Bash에는 만들지 않는다
export function acpDraft(toolName: string, input: Record<string, unknown>): RuleDraft | null {
  if (toolName === 'Bash') {
    const command = commandOf(input)
    return command === null ? null : { toolName, ruleContent: command }
  }
  return ACP_WHOLE_TOOLS.has(toolName) ? { toolName, ruleContent: null } : null
}

export function matchesAcp(rules: AllowRule[], toolName: string, input: Record<string, unknown>): boolean {
  const draft = acpDraft(toolName, input)
  return draft !== null && rules.some((r) => sameRule(r, draft))
}
