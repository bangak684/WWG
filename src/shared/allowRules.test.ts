import { expect, test } from 'vitest'
import { acpDraft, draftsFromSuggestions, matchesAcp, ruleLabel, ruleString } from './allowRules'
import type { AllowRule } from './types'

const bashRule = { type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }] }

test('Claude Code 규칙 문자열로 바꾸고 괄호는 감싼다', () => {
  expect(ruleString({ toolName: 'Bash', ruleContent: 'npm test:*' })).toBe('Bash(npm test:*)')
  expect(ruleString({ toolName: 'mcp__srv__tool', ruleContent: null })).toBe('mcp__srv__tool')
  expect(ruleString({ toolName: 'Bash', ruleContent: 'echo (a)\\b' })).toBe('Bash(echo \\(a\\)\\\\b)')
})

test('화면 이름은 도구 전체 규칙을 그렇다고 적고 명령 목록은 이어 쓴다', () => {
  expect(ruleLabel({ toolName: 'Edit', ruleContent: null })).toBe('Edit (모든 호출)')
  expect(ruleLabel({ toolName: 'Bash', ruleContent: 'git status' })).toBe('Bash(git status)')
  expect(ruleLabel({ toolName: 'Bash', ruleContent: '["ls","-la"]' })).toBe('Bash(ls -la)')
})

test('제안 중 허용 규칙만 고르고 같은 규칙은 한 번만 넣는다', () => {
  const suggestions = [
    bashRule,
    { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
    { type: 'addDirectories', directories: ['/x'], destination: 'session' },
    { type: 'addRules', behavior: 'deny', destination: 'session', rules: [{ toolName: 'Bash', ruleContent: 'rm:*' }] },
    { type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }, { toolName: 'WebFetch', ruleContent: 'domain:example.com' }, { toolName: '' }, null] },
  ]
  expect(draftsFromSuggestions({ suggestions })).toEqual([
    { toolName: 'Bash', ruleContent: 'npm test:*' },
    { toolName: 'WebFetch', ruleContent: 'domain:example.com' },
  ])
  expect(draftsFromSuggestions({ suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'mcp__a__b' }, { toolName: 'WebSearch', ruleContent: '*' }] }] })).toEqual([{ toolName: 'mcp__a__b', ruleContent: null }, { toolName: 'WebSearch', ruleContent: null }])
  expect(draftsFromSuggestions({})).toEqual([])
  expect(draftsFromSuggestions({ suggestions: '목록 아님' })).toEqual([])
})

test('Claude Code가 막은 요청에는 항상 허용을 내지 않는다', () => {
  expect(draftsFromSuggestions({ suggestions: [bashRule], suppressAlwaysAllowRule: true })).toEqual([])
  expect(draftsFromSuggestions({ suggestions: [bashRule], autoModeUnchecked: true })).toEqual([])
  expect(draftsFromSuggestions({ suggestions: [bashRule], matchedAskRule: { source: 'userSettings', toolName: 'Bash' } })).toEqual([])
})

test('ACP 규칙: 명령은 똑같은 명령만, 아는 도구는 그 도구 전체, 모르는 도구는 없다', () => {
  expect(acpDraft('Bash', { command: 'npm test' })).toEqual({ toolName: 'Bash', ruleContent: 'npm test' })
  expect(acpDraft('Bash', { command: ['ls', '-la'] })).toEqual({ toolName: 'Bash', ruleContent: '["ls","-la"]' })
  expect(acpDraft('Bash', { description: '명령 실행' })).toBeNull()
  expect(acpDraft('Bash', { command: '  ' })).toBeNull()
  expect(acpDraft('Edit', { path: 'a.ts' })).toEqual({ toolName: 'Edit', ruleContent: null })
  expect(acpDraft('도구', {})).toBeNull()
})

test('ACP 요청이 저장된 규칙에 맞는지 본다', () => {
  const rule = (toolName: string, ruleContent: string | null): AllowRule => ({ id: toolName, agent: 'omp', dir: '/a', toolName, ruleContent, createdAt: 0 })
  const rules = [rule('Bash', 'npm test'), rule('Read', null)]
  expect(matchesAcp(rules, 'Bash', { command: 'npm test' })).toBe(true)
  expect(matchesAcp(rules, 'Bash', { command: 'npm test && rm -rf /' })).toBe(false)
  expect(matchesAcp(rules, 'Read', { path: '/etc/hosts' })).toBe(true)
  expect(matchesAcp(rules, 'Edit', { path: 'a' })).toBe(false)
  expect(matchesAcp(rules, '도구', {})).toBe(false)
})
