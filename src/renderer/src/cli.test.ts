import { expect, test, vi } from 'vitest'
import type { ProviderView } from '../../shared/providers'
import { checkConnection, cliChoices, cliValue } from './cli'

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

test('연결 확인은 새로 읽은 모델 수와 모델 선택 미지원, 시간 초과와 오류를 구분한다', async () => {
  const cli = { id: 'muse', command: 'muse' }
  const read = vi.fn().mockResolvedValueOnce([{}, {}]).mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("Error invoking remote method 'wwg:cliModels': Error: 시간 초과"))
    .mockRejectedValueOnce(new Error('응답 오류'))
  expect((await checkConnection(cli, read)).text).toContain('모델 2개')
  expect(read).toHaveBeenCalledWith('muse', true)
  expect((await checkConnection(cli, read)).text).toContain('모델 선택 목록을 제공하지 않습니다')
  expect((await checkConnection(cli, read)).text).toBe('시간 초과')
  expect((await checkConnection(cli, read)).text).toContain('응답 오류')
})

test('로그인이 필요할 때만 안내 명령이나 CLI 명령 하나를 보여 준다', async () => {
  const read = vi.fn().mockRejectedValue(new Error('로그인이 필요합니다 (Authentication required)'))
  expect((await checkConnection({ id: 'codex', command: 'npx', login: 'codex login' }, read)).login).toBe('codex login')
  expect((await checkConnection({ id: 'omp', command: 'omp' }, read)).login).toBe('omp')
  expect((await checkConnection({ id: 'custom', command: '/a b/cli' }, read)).login).toBe("'/a b/cli'")
})
