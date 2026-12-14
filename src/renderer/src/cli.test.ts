import { expect, test } from 'vitest'
import type { ProviderView } from '../../shared/providers'
import { cliChoices, cliValue } from './cli'

const agents = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }, { id: 'opencode', name: 'OpenCode' }]
const providers = [{ id: 'login', name: 'Claude Code 로그인', kind: 'login', hasSecret: false }, { id: 'p-1', name: '회사 Bedrock', kind: 'bedrock', hasSecret: true }] as ProviderView[]

test('Claude Code는 연결마다 한 줄, 다른 CLI는 하나씩 나온다', () => {
  expect(cliChoices(agents, providers)).toEqual([
    { value: 'claude:login', label: 'Claude Code', agent: 'claude', provider: 'login' },
    { value: 'claude:p-1', label: 'Claude Code · 회사 Bedrock', agent: 'claude', provider: 'p-1' },
    { value: 'codex', label: 'Codex', agent: 'codex', provider: null },
    { value: 'opencode', label: 'OpenCode', agent: 'opencode', provider: null },
  ])
})

test('세션이 지금 쓰는 CLI의 값을 낸다', () => {
  expect(cliValue({ agent: 'claude', provider: 'p-1' })).toBe('claude:p-1')
  expect(cliValue({ agent: 'claude', provider: null })).toBe('claude:login')
  expect(cliValue({ agent: 'opencode', provider: null })).toBe('opencode')
})
