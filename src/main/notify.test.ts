import { expect, test } from 'vitest'
import type { NotifyLevel } from '../shared/multi'
import type { PendingRequest, WwgEvent } from '../shared/types'
import { Notifier, requestBody, type Notice } from './notify'

const KEY = 'k1'

function setup(over: { focused?: boolean; level?: NotifyLevel } = {}) {
  const shown: Notice[] = []
  let focused = over.focused ?? false
  const notifier = new Notifier({
    isFocused: () => focused,
    show: (n) => shown.push(n),
    describe: (key) => (key === KEY ? { title: '목록 제목', dir: '/Users/me/n8n' } : null),
    level: () => over.level ?? 'all',
  })
  const send = (...events: WwgEvent[]) => events.forEach((e) => notifier.observe(e))
  const state = (s: 'running' | 'requires_action' | 'idle' | 'error', key = KEY): WwgEvent => ({ type: 'patch', key, patch: { state: s } })
  return { notifier, shown, send, state, setFocused: (v: boolean) => (focused = v) }
}

const bash: PendingRequest = { id: 'r1', kind: 'permission', toolName: 'Bash', input: { command: 'npm install' } }
const pending = (...list: PendingRequest[]): WwgEvent => ({ type: 'patch', key: KEY, patch: { pending: list, state: list.length ? 'requires_action' : 'running' } })
const answer = (text: string): WwgEvent => ({ type: 'ops', key: KEY, ops: [{ op: 'add', entry: { kind: 'assistant', id: `a:${text}`, text } }] })

test('권한 요청이 새로 오면 도구와 핵심 인자로 알린다', () => {
  const { shown, send, state } = setup()
  send(state('running'), pending(bash))
  expect(shown).toEqual([{ key: KEY, kind: 'request', title: '승인 요청 · n8n / 목록 제목', body: 'Bash: npm install' }])
})

test('같은 요청은 다시 알리지 않고, 새 요청만 알린다', () => {
  const { shown, send, state } = setup()
  const edit: PendingRequest = { id: 'r2', kind: 'permission', toolName: 'Edit', input: { file_path: 'src/App.tsx' } }
  send(state('running'), pending(bash), pending(bash), pending(bash, edit))
  expect(shown.map((n) => n.body)).toEqual(['Bash: npm install', 'Edit: src/App.tsx'])
})

test('한꺼번에 여러 요청이 오면 한 번에 묶어 알린다', () => {
  const { shown, send } = setup()
  send(pending(bash, { ...bash, id: 'r2' }, { ...bash, id: 'r3' }))
  expect(shown).toHaveLength(1)
  expect(shown[0].body).toBe('Bash: npm install 외 2건')
})

test('질문은 첫 질문 글로 알린다', () => {
  const { shown, send } = setup()
  const q: PendingRequest = { id: 'q1', kind: 'question', questions: [{ question: '어느 폴더에 둘까요?', header: '위치', options: [], multiSelect: false }] }
  send(pending(q))
  expect(shown[0]).toMatchObject({ kind: 'request', title: '질문 · n8n / 목록 제목', body: '어느 폴더에 둘까요?' })
})

test('실행하다 멈추면 마지막 답의 첫 부분으로 완료를 알린다', () => {
  const { shown, send, state } = setup()
  send(state('running'), answer('중간 글'), answer('다 고쳤습니다.\n\n테스트도 통과합니다.'), state('idle'))
  expect(shown).toEqual([{ key: KEY, kind: 'done', title: '작업 완료 · n8n / 목록 제목', body: '다 고쳤습니다. 테스트도 통과합니다.' }])
})

test('하위 세션과 백그라운드 작업이 끝나고 마지막 대기 질문을 처리해야 완료를 한 번 알린다', () => {
  const { send, shown, state } = setup()
  const child = { key:'sub:1', sessionId:'s1', title:'검토', agent:'codex', state:'running' as const, startedAt:1 }
  const view = { ...child, parentKey:KEY, subagent:true, tasks:[] } as unknown as Extract<WwgEvent,{ type:'opened' }>['view']
  send(state('running'), { type:'opened', view }, { type:'patch', key:KEY, patch:{
    tasks:[{ id:'b', description:'빌드', kind:'task', status:'running' }], subagents:[child],
  } }, answer('중간 답'), state('idle'))
  expect(shown).toEqual([])
  send(state('idle',child.key), { type:'patch',key:KEY,patch:{ subagents:[{ ...child, state:'idle' }] } })
  expect(shown).toEqual([])
  send({ type:'patch',key:KEY,patch:{ outbox:{ items:[{ id:'f', preview:'질문', images:0, effort:null }] } } },
    { type:'patch',key:KEY,patch:{ tasks:[], state:'idle' } })
  expect(shown).toEqual([])
  send(state('running'), { type:'patch',key:KEY,patch:{ outbox:undefined } }, answer('최종 답'), state('idle'), state('idle'))
  expect(shown).toEqual([expect.objectContaining({ key:KEY, kind:'done', body:'최종 답' })])
})

test('오류 결과 후 유휴 상태로 복귀해도 성공 알림을 보내지 않는다', () => {
  const { send, shown, state } = setup()
  send(state('running'), { type:'ops', key:KEY, ops:[{ op:'add', entry:{ kind:'error', id:'e', text:'시간 초과' } }] },
    state('idle'), state('idle'))
  expect(shown).toEqual([expect.objectContaining({ kind:'error', body:'시간 초과' })])
})

test('시스템 알림의 제목과 명령·답변에서 인증값을 가리고 원문은 바꾸지 않는다', () => {
  const { send, shown, state } = setup()
  const request = { ...bash, input:{ command:'curl -H "Authorization: Bearer private-value-1"' } }
  const response = '처리 완료 API_KEY=private-value-2'
  send({ type:'patch', key:KEY, patch:{ title:'연결 확인 access_token=private-value-3' } }, state('running'), pending(request), pending(), answer(response), state('idle'))
  expect(shown).toHaveLength(2)
  expect(JSON.stringify(shown)).not.toContain('private-value')
  expect(shown[1].body).toContain('처리 완료')
  expect(request.input.command).toContain('private-value-1')
})

test.each([
  'refresh_token=private-value%2Fsecret',
  'Authorization: Basic private-value',
  'Authorization: Bearer "private-value"',
  'Authorization: Token "a private-value"',
  'GITHUB_TOKEN=private-value',
  'WWG_CORAL_LOCAL=private-value',
  'AWS_ACCESS_KEY_ID=private-value',
  'WSS://user:private-value@host.invalid/path',
  'postgresql://user:private-value@host.invalid/db',
  'api_key="private-value',
  'cli --github-token "a private-value"',
  '{"env":{"SLACK_BOT_TOKEN":"private-value","NPM_TOKEN":"private-value"}}',
  'https://user:private-value@host.invalid/v1?token=private-value',
  '{"client_secret":"private-value","password":"a private-value"}',
  'Cookie: session=private-value; auth=private-value',
  'X-API-Key: private-value%2Fsecret',
  'https://private-value@host.invalid/path',
  'https://user:private-value@host.invalid/',
  '{"token":"private-value","accessToken":"private-value"}',
  'cli --token private-value --password "a private-value"',
  'cli --api-key private-value --auth-token=private-value',
  'cli --client-secret "a private-value" --access-token private-value',
  'Authorization: Bearer private-value',
  'AWS_SECRET_ACCESS_KEY=private-value AWS_SESSION_TOKEN=private-value',
])('알림 미리보기의 인증 필드를 본문 길이 제한 전 가린다 · %s', value => {
  const { shown, send, state } = setup()
  send(state('running'), answer('완료 ' + value), state('idle'))
  expect(shown[0].body).toContain('완료')
  expect(shown[0].body).not.toMatch(/private-value|%2Fsecret/)
})

test('값이 빈 인증 필드와 토큰 수가 뒤의 오류 상태를 가리지 않는다', () => {
  const { shown, send, state } = setup()
  send(state('running'), answer('입력 input_tokens=30, output_tokens=10\nAuthorization:\nHTTP 503\napi_key=\n재시도'), state('idle'))
  expect(shown[0].body).toContain('input_tokens=30, output_tokens=10')
  expect(shown[0].body).toContain('HTTP 503')
  expect(shown[0].body).toContain('재시도')
})

test('긴 답은 한 줄로 줄인다', () => {
  const { shown, send, state } = setup()
  send(state('running'), answer('가'.repeat(300)), state('idle'))
  expect(shown[0].body).toHaveLength(120)
  expect(shown[0].body.endsWith('…')).toBe(true)
})

test('새 차례가 시작되면 지난 답을 쓰지 않는다', () => {
  const { shown, send, state } = setup()
  const user: WwgEvent = { type: 'ops', key: KEY, ops: [{ op: 'add', entry: { kind: 'user', id: 'u', text: '다음' } }] }
  send(answer('지난 답'), user, state('running'), state('idle'))
  expect(shown[0].body).toBe('응답이 끝났습니다')
})

test('대기에서 대기로, 처음 연 세션의 대기는 알리지 않는다', () => {
  const { shown, send, state } = setup()
  send(state('idle'), state('idle'), state('running'), state('running'))
  expect(shown).toEqual([])
})

test('승인을 기다리다 답하고 끝나면 요청과 완료를 각각 알린다', () => {
  const { shown, send, state } = setup()
  send(state('running'), pending(bash), pending(), state('idle'))
  expect(shown.map((n) => n.kind)).toEqual(['request', 'done'])
})

test('오류는 한 번만, 마지막 오류 글로 알린다', () => {
  const { shown, send, state } = setup()
  const err: WwgEvent = { type: 'ops', key: KEY, ops: [{ op: 'add', entry: { kind: 'error', id: 'e', text: 'Not logged in' } }] }
  send(state('running'), err, state('error'), state('error'))
  expect(shown).toEqual([{ key: KEY, kind: 'error', title: '오류 · n8n / 목록 제목', body: 'Not logged in' }])
})

test('창에 포커스가 있으면 알리지 않지만 상태는 따라간다', () => {
  const { shown, send, state, setFocused } = setup({ focused: true })
  send(state('running'), pending(bash))
  setFocused(false)
  send(pending(bash), pending(), state('idle'))
  expect(shown.map((n) => n.kind)).toEqual(['done']) // 이미 본 요청은 창을 떠난 뒤에도 다시 알리지 않는다
})

test('stop 뒤로는 알리지 않는다 (앱 종료 때 세션을 닫는 변화)', () => {
  const { notifier, shown, send, state } = setup()
  send(state('running'))
  notifier.stop()
  send(state('idle'))
  expect(shown).toEqual([])
})

test('제목 패치가 오면 그 이름을 쓰고, 모르는 세션은 "세션"으로 부른다', () => {
  const { shown, send, state } = setup()
  send({ type: 'patch', key: KEY, patch: { title: '폴더 정리' } }, state('running'), state('idle'))
  send(state('running', 'k9'), state('idle', 'k9'))
  expect(shown.map((n) => n.title)).toEqual(['작업 완료 · n8n / 폴더 정리', '작업 완료 · 세션'])
})

test('delta와 select는 무시한다', () => {
  const { shown, send } = setup()
  send({ type: 'delta', key: KEY, text: '안' }, { type: 'select', key: KEY })
  expect(shown).toEqual([])
})

test('requestBody: 인자가 없으면 도구 이름만', () => {
  expect(requestBody({ id: 'x', kind: 'permission', toolName: 'WebFetch', input: {} })).toBe('WebFetch')
  expect(requestBody({ id: 'x', kind: 'permission', toolName: 'Bash', input: { command: 'ls\n  -la' } })).toBe('Bash: ls -la')
})

test('예약 실행으로 열린 세션도 끝나면 알리고, 예약 목록과 지운 세션 이벤트는 넘어간다', () => {
  const { shown, send, state } = setup()
  const view = { key: KEY, title: '예약', state: 'idle' } as unknown as Extract<WwgEvent, { type: 'opened' }>['view']
  send({ type: 'opened', view }, { type: 'schedules', schedules: [] }, state('running'), answer('정리 끝'), state('idle'))
  expect(shown).toEqual([{ key: KEY, kind: 'done', title: '작업 완료 · n8n / 예약', body: '정리 끝' }])
  send({ type: 'gone', key: KEY })
  expect(() => send(state('idle'))).not.toThrow()
})

test('알림 수준을 "확인이 필요할 때만"으로 두면 끝났다는 알림은 빼고, 끄면 아무것도 알리지 않는다', () => {
  const some = setup({ level: 'requests' })
  some.send(some.state('running'), pending(bash), pending(), some.state('idle'))
  expect(some.shown.map((n) => n.kind)).toEqual(['request'])
  const none = setup({ level: 'off' })
  none.send(none.state('running'), pending(bash), pending(), none.state('idle'))
  expect(none.shown).toEqual([])
})

test('자동 협업 중에는 승인을 알리되 중간 단계의 완료는 건너뛰고 종합 결과 한 건만 보낸다', () => {
  const { send, shown, state } = setup()
  send({ type:'patch', key:KEY, patch:{ teamId:'root' } }, state('running'), answer('검토'), state('idle'))
  send(state('running'), pending(bash), pending(), state('idle'))
  expect(shown.map(n=>n.kind)).toEqual(['request'])
  send({type:'patch',key:KEY,patch:{teamId:undefined,teamResult:{status:'done',text:'두 검사를 통과했습니다.'},state:'idle'}})
  expect(shown.map(n=>n.kind)).toEqual(['request','done'])
  expect(shown[1].body).toContain('검사')
})
