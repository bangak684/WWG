import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sameRule, type RuleDraft } from '../shared/allowRules'
import type { AllowRule } from '../shared/types'

export type RuleStore = {
  list(agent: string, dir: string): AllowRule[]
  add(agent: string, dir: string, drafts: RuleDraft[]): AllowRule[] // 저장한 뒤 그 폴더·에이전트의 목록
  remove(id: string): AllowRule | null // 지운 규칙. 없으면 null
}

const isRule = (v: unknown): v is AllowRule => {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return typeof r.id === 'string' && typeof r.agent === 'string' && typeof r.dir === 'string' && typeof r.toolName === 'string' && r.toolName !== '' &&
    (r.ruleContent === null || typeof r.ruleContent === 'string') && typeof r.createdAt === 'number'
}

// 파일 내용: {"rules": [...]}. file이 없으면 메모리에만 둔다(테스트용)
// 파일이 없거나 틀리면 빈 목록으로 시작한다. 그래도 넓어지지 않는다: 규칙이 없으면 묻는다
export function createRuleStore(file?: string, now: () => number = Date.now): RuleStore {
  let rules: AllowRule[] | null = null
  const all = (): AllowRule[] => {
    if (rules) return rules
    rules = []
    if (!file) return rules
    try {
      const list = (JSON.parse(readFileSync(file, 'utf8')) as { rules?: unknown }).rules
      if (Array.isArray(list)) rules = list.filter(isRule)
    } catch {
      // 빈 목록
    }
    return rules
  }
  const save = () => {
    if (!file) return
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify({ rules: all() }, null, 2))
    renameSync(`${file}.tmp`, file)
  }
  const list = (agent: string, dir: string) => all().filter((r) => r.agent === agent && r.dir === dir)
  return {
    list,
    add(agent, dir, drafts) {
      const fresh = drafts.filter((d, i) => !list(agent, dir).some((r) => sameRule(r, d)) && drafts.findIndex((x) => sameRule(x, d)) === i)
      if (fresh.length) {
        rules = [...all(), ...fresh.map((d) => ({ id: randomUUID(), agent, dir, toolName: d.toolName, ruleContent: d.ruleContent, createdAt: now() }))]
        save()
      }
      return list(agent, dir)
    },
    remove(id) {
      const rule = all().find((r) => r.id === id) ?? null
      if (!rule) return null
      rules = all().filter((r) => r !== rule)
      save()
      return rule
    },
  }
}
