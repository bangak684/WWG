import { expect, test, vi } from 'vitest'
import type { ProviderView } from '../../shared/providers'
import { checkConnection, cliChoices, cliValue, cliModelLabel, effortName, needsNewSession, pickerChoices, pickerKey, scheduleModelRead, switchCli } from './cli'

const agents = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }, { id: 'opencode', name: 'OpenCode' }]
const providers = [{ id: 'login', name: 'Claude Code 로그인', kind: 'login', hasSecret: false }, { id: 'p-1', name: '회사 Bedrock', kind: 'bedrock', hasSecret: true }] as ProviderView[]

const clis = cliChoices(agents, providers)
const view = { key: 'new:1', agent: 'claude', provider: 'login', model: 'opus', entries: [] }
const opus = { value: 'opus[1m]', displayName: '긴 문맥', supportsAutoMode: true }
const other = { value: 'other', displayName: '다른 모델', supportsAutoMode: false }
const lists = new Map([['claude:login', [opus, other]], ['opencode', [opus]]])

test('CLI를 훑으면 마지막 줄만 300ms 뒤에 읽고 클릭·모델 칸 이동은 바로 읽는다', () => {
  vi.useFakeTimers()
  try {
    const read = vi.fn()
    for (const cli of clis) {
      const cancel = scheduleModelRead(cli.value, 'cli', undefined, read)
      vi.advanceTimersByTime(100)
      cancel?.()
    }
    scheduleModelRead('codex', 'cli', undefined, read)
    vi.advanceTimersByTime(299)
    expect(read).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(read.mock.calls).toEqual([['codex', false]])
    scheduleModelRead('opencode', 'model', undefined, read)
    expect(read).toHaveBeenLastCalledWith('opencode', false)
    for (const result of [[], [opus], null, 'error'] as const) scheduleModelRead('codex', 'model', result, read)
    vi.runAllTimers()
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

test('찾기는 연결 이름과 읽어 둔 모델 이름·값을 함께 거른다', () => {
  const search = (q: string) => pickerChoices(clis, lists, { hidden: {} }, view, q).map(({ cli, models }) => [cli.value, models.map((m) => m.displayName)])
  expect(search(' BEDROCK ')).toEqual([['claude:p-1', ['기본 모델']]])
  expect(search('claude code')).toEqual([['claude:login', ['기본 모델', '긴 문맥', '다른 모델']], ['claude:p-1', ['기본 모델']]])
  expect(search('문맥')).toEqual([['claude:login', ['긴 문맥']], ['opencode', ['긴 문맥']]])
  expect(search('OPUS[1M]')).toEqual(search('문맥'))
  expect(search('없음')).toEqual([])
})

test('선택 창에서 끈 모델은 지금 쓰는 연결의 현재 모델만 남긴다', () => {
  const hidden = { 'claude:login': [opus.value, other.value], opencode: [opus.value] }
  const rows = pickerChoices(clis, lists, { hidden }, view, '')
  expect(rows.map((r) => r.models.map((m) => m.value))).toEqual([['', opus.value], [''], [''], ['']])
  expect(pickerChoices(clis, lists, { hidden }, view, '다른 모델')).toEqual([])
})

test('목록이 늦거나 실패해도 기본 모델을 고를 수 있고 다른 CLI의 모델은 섞이지 않는다', () => {
  const pending = new Map<string, typeof opus[] | 'error' | null>([['codex', 'error'], ['opencode', null]])
  const choices = () => pickerChoices(clis, pending, { hidden: {} }, view, '').map((row) => row.models.map((m) => m.value))
  expect(choices()).toEqual([['', 'opus'], [''], [''], ['']])
  pending.set('opencode', [other])
  pending.set('claude:login', [opus])
  expect(choices()).toEqual([['', opus.value], [''], [''], ['', other.value]])
})

test('입력창 단추는 연결 이름과 모델 표시 이름을 쓰고 모르면 기본 모델로 보인다', () => {
  expect(cliModelLabel(clis[1].label, view.model, [opus])).toBe('Claude Code · 회사 Bedrock · 긴 문맥')
  expect(cliModelLabel('Codex', null, [])).toBe('Codex · 기본 모델')
  expect(cliModelLabel('OpenCode', 'vendor/model', [])).toBe('OpenCode · vendor/model')
})

test('추론 강도 다섯 가지는 한국어로, 그 밖에는 CLI 이름으로 보이고 기본은 단추에서 뺀다', () => {
  const choices = ['low', 'medium', 'high', 'xhigh', 'max', 'deep'].map((value) => ({ value, displayName: 'Deep' }))
  expect(choices.map(effortName)).toEqual(['낮음', '보통', '높음', '매우 높음', '최대', 'Deep'])
  expect(cliModelLabel('Codex', 'opus', [opus], { effort: 'xhigh', effortChoices: choices })).toBe('Codex · 긴 문맥 · 매우 높음')
  expect(cliModelLabel('Codex', null, [], { effort: 'deep', effortChoices: choices })).toBe('Codex · 기본 모델 · Deep')
  expect(cliModelLabel('Codex', null, [], { effort: null, effortChoices: choices })).toBe('Codex · 기본 모델')
})

test('대화를 시작한 뒤 다른 CLI나 연결을 골라야 새 세션을 연다', () => {
  const started = { ...view, entries: [{ kind: 'user' as const, id: '1', text: '안녕' }] }
  expect(needsNewSession(view, clis[2])).toBe(false)
  expect(needsNewSession(started, clis[0])).toBe(false)
  expect(needsNewSession(started, clis[1])).toBe(true)
  expect(needsNewSession(started, clis[2])).toBe(true)
  expect(needsNewSession({ ...view, key: 'saved' }, clis[2])).toBe(true)
})

test('선택 창 글쇠는 목록 안에서 순환하고 두 목록 사이를 옮기며 조합 중에는 고르지 않는다', () => {
  expect(pickerKey('ArrowUp', 'cli', 0, 3)).toBe(2)
  expect(pickerKey('ArrowDown', 'model', 2, 3)).toBe(0)
  expect(pickerKey('ArrowDown', 'cli', 0, 0)).toBeNull()
  expect(pickerKey('Tab', 'cli', 0, 1)).toBe('model')
  expect(pickerKey('Tab', 'model', 0, 1)).toBe('cli')
  expect(pickerKey('ArrowRight', 'cli', 0, 1)).toBe('model')
  expect(pickerKey('ArrowLeft', 'model', 0, 1)).toBe('cli')
  expect(pickerKey('Enter', 'model', 0, 1, true)).toBeNull()
  expect(pickerKey('Enter', 'model', 0, 1)).toBe('pick')
  expect(pickerKey('Escape', 'cli', 0, 0)).toBe('close')
})

test('CLI를 바꾼 뒤 연결과 모델을 순서대로 적용하고 다른 CLI의 기본 모델은 그대로 둔다', async () => {
  const calls: string[] = []
  const record = async (_key: string, value: string) => { calls.push(value) }
  const api = { setAgent: record, setProvider: record, setModel: record, setEffort: vi.fn() }
  await switchCli({ ...view, agent: 'codex', provider: null }, clis[1], 'opus', api)
  await switchCli(view, clis[2], '', api)
  await switchCli(view, clis[0], '', api)
  expect(calls).toEqual(['claude', 'p-1', 'opus', 'codex', ''])
})

test('새 세션은 모델 다음에 강도를 적용하고 미지원 값만 건너뛴다', async () => {
  const calls: string[] = []
  const api = {
    setAgent: vi.fn(), setProvider: vi.fn(),
    setModel: async (key: string, model: string) => { calls.push(key, model) },
    setEffort: vi.fn(async (key: string, effort: string | null) => { calls.push(key, String(effort)) }),
  }
  const next = { ...view, key: 'new:2', agent: 'codex', provider: null, model: null }
  await switchCli(next, clis[2], 'two', api, 'high')
  expect(calls).toEqual(['new:2', 'two', 'new:2', 'high'])
  api.setEffort.mockRejectedValueOnce(new Error('잘못된 요청'))
  await switchCli(next, clis[2], '', api, 'max')
  api.setEffort.mockRejectedValueOnce(new Error('적용 실패'))
  await expect(switchCli(next, clis[2], '', api, 'high')).rejects.toThrow('적용 실패')
})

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
