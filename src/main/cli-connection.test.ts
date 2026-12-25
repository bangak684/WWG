import { expect, test, vi } from 'vitest'
import { checkConnection } from './cli-connection'

test('연결 확인은 새로 읽은 모델 수와 모델 선택 미지원, 시간 초과와 오류를 구분한다', async () => {
  const cli = { id: 'muse', command: 'muse' }
  const read = vi.fn().mockResolvedValueOnce([{}, {}]).mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error('시간 초과'))
    .mockRejectedValueOnce(new Error('응답 오류'))
  expect((await checkConnection(cli, read)).message).toContain('모델 2개')
  expect(read).toHaveBeenCalledWith('muse', true)
  expect((await checkConnection(cli, read)).message).toContain('모델 선택 목록을 제공하지 않습니다')
  expect((await checkConnection(cli, read)).message).toBe('시간 초과')
  expect((await checkConnection(cli, read)).message).toContain('응답 오류')
})

test('로그인이 필요할 때만 안내 명령이나 CLI 명령 하나를 보여 준다', async () => {
  const read = vi.fn().mockRejectedValue(new Error('로그인이 필요합니다 (Authentication required)'))
  expect((await checkConnection({ id: 'codex', command: 'npx', login: 'codex login' }, read)).login).toBe('codex login')
  expect((await checkConnection({ id: 'omp', command: 'omp' }, read)).login).toBe('omp')
  expect((await checkConnection({ id: 'custom', command: '/a b/cli' }, read)).login).toBe("'/a b/cli'")
})
