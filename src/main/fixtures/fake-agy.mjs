// Antigravity CLI의 `agy acp`를 흉내 내는 가짜 ACP 에이전트. 공식 문서(antigravity.google/docs/ide/extensions/acp)에 적힌 동작만 따른다:
// 프로토콜 버전 1, 이름 'Antigravity ACP Server', 세션 불러오기 지원, 로그인이 없으면 -32000 'Authentication required',
// 명령·편집 전에 허용(Allow)·거절(Deny)을 묻는다. 허용·거절 선택지의 kind(allow_once/reject_once)는 문서에 없어 가정이다.
// FAKE_AGY_AUTH=missing 이면 로그인이 안 된 상태로 답한다. FAKE_AGY_COMMAND로 실행하려는 명령을 바꾼다
import { createInterface } from 'node:readline'

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
const loggedIn = process.env.FAKE_AGY_AUTH !== 'missing'
const waiting = new Map()
let nextId = 1000
let count = 0

const ask = (params) =>
  new Promise((resolve) => {
    const id = nextId++
    waiting.set(id, resolve)
    send({ id, method: 'session/request_permission', params })
  })

process.stdout.write('Antigravity ACP Server starting\n') // 프로토콜이 아닌 줄도 섞여 나온다고 보고 건너뛰는지 본다

createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line)
  if (msg.method === undefined) {
    waiting.get(msg.id)?.(msg.result)
    waiting.delete(msg.id)
    return
  }
  const { id, method, params } = msg
  const authError = () => send({ id, error: { code: -32000, message: 'Authentication required' } })
  switch (method) {
    case 'initialize':
      return send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server' },
          agentCapabilities: { loadSession: true },
          authMethods: [{ id: 'oauth-personal', name: 'Continue with Google' }, { id: 'gemini-api-key', name: 'Gemini API key' }],
        },
      })
    case 'session/new':
      if (!loggedIn) return authError()
      return send({ id, result: { sessionId: `agy-${++count}`, modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] } } })
    case 'session/load':
      if (!loggedIn) return authError()
      if (params.sessionId !== 'agy-old') return send({ id, error: { code: -32002, message: `Session not found: ${params.sessionId}` } })
      update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '지난 질문' } })
      update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '지난 답' } })
      return send({ id, result: {} })
    case 'session/prompt': {
      const sid = params.sessionId
      // 문서에 없는 알림 종류(명령 목록, 모드 바뀜, 생각)는 건너뛰어야 한다
      update(sid, { sessionUpdate: 'available_commands_update', availableCommands: [] })
      update(sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '생각 중' } })
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '실행하겠습니다.' } })
      const command = process.env.FAKE_AGY_COMMAND ?? 'npm test'
      update(sid, { sessionUpdate: 'tool_call', toolCallId: 'c1', title: command, kind: 'execute', status: 'pending', rawInput: { command } })
      const answer = await ask({
        sessionId: sid,
        toolCall: { toolCallId: 'c1' },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ],
      })
      const picked = answer?.outcome?.optionId ?? answer?.outcome?.outcome
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: picked === 'allow' ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: `고름: ${picked}` } }] })
      return send({ id, result: { stopReason: 'end_turn' } })
    }
    case 'session/cancel':
      return
    default:
      if (id !== undefined) send({ id, error: { code: -32601, message: 'Method not found' } })
  }
})
