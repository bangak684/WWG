// 테스트용 가짜 ACP 에이전트. 표준 입출력으로 한 줄에 하나씩 JSON-RPC를 주고받는다
import { appendFileSync, realpathSync } from 'node:fs'
import { createInterface } from 'node:readline'

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
const text = (t) => ({ type: 'text', text: t })
const waiting = new Map()
let next = 1000
let cost = 0
// 모델을 고를 수 있다고 알리는 에이전트(OpenCode 등)의 모양
const model = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'a/one', options: [{ value: 'a/one', name: 'a/One' }, { value: 'b/two', name: 'b/Two' }] }

const ask = (method, params) =>
  new Promise((resolve) => {
    const id = next++
    waiting.set(id, resolve)
    send({ id, method, params })
  })

process.stdout.write('로그 한 줄: 프로토콜이 아니다\n')

createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line)
  if (msg.method === undefined) {
    waiting.get(msg.id)?.(msg.result)
    waiting.delete(msg.id)
    return
  }
  const p = msg.params ?? {}
  if (process.argv[2]) appendFileSync(process.argv[2], JSON.stringify({ method: msg.method, cwd: p.cwd && realpathSync(p.cwd), dir: process.cwd() }) + '\n')
  switch (msg.method) {
    case 'initialize':
      return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    case 'session/new':
      if (process.argv[3] === 'permission') {
        const answer = await ask('session/request_permission', {
          toolCall: { toolCallId: 'probe', kind: 'read', title: 'Read a.txt', rawInput: { path: 'a.txt' } },
          options: [{ optionId: 'once', kind: 'allow_once', name: '한 번' }],
        })
        if (answer?.outcome?.outcome !== 'cancelled') return send({ id: msg.id, error: { code: -32603, message: '목록 조회에서 권한을 허용했습니다' } })
      }
      if (process.argv[3] === 'empty') return send({ id: msg.id, result: { sessionId: 'fake-1' } })
      if (process.argv[3] === 'login') return send({ id: msg.id, error: { code: -32000, message: 'Authentication required' } })
      return send({ id: msg.id, result: { sessionId: 'fake-1', configOptions: [model] } })
    case 'session/set_config_option':
      if (p.configId !== 'model' || !model.options.some((o) => o.value === p.value)) return send({ id: msg.id, error: { code: -32602, message: '모르는 모델' } })
      model.currentValue = p.value
      return send({ id: msg.id, result: { configOptions: [model] } })
    case 'session/load':
      update(p.sessionId, { sessionUpdate: 'user_message_chunk', content: text('지난 질문') })
      update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('지난 답') })
      return send({ id: msg.id, result: null })
    case 'session/prompt': {
      const said = p.prompt?.[0]?.text ?? ''
      if (said === '죽어') process.exit(3)
      if (said === '사용량') {
        cost += 0.25
        update(p.sessionId, { sessionUpdate: 'usage_update', used: 11298, size: 200000, cost: { amount: cost, currency: 'USD' } })
        return send({ id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 11037, outputTokens: 5, totalTokens: 11298, cachedReadTokens: 256 } } })
      }
      if (said === '토큰만') return send({ id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 20, cachedWriteTokens: 3, outputTokens: 2 } } })
      if (said === '무료') {
        update(p.sessionId, { sessionUpdate: 'usage_update', cost: { amount: 0, currency: 'USD' } })
        return send({ id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 1 } } })
      }
      // 실시간으로 받은 글을 되울려 보내는 에이전트도 있다
      update(p.sessionId, { sessionUpdate: 'user_message_chunk', content: text(said) })
      update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('고치겠') })
      update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('습니다.') })
      update(p.sessionId, { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Edit a.txt', kind: 'edit', status: 'pending', rawInput: { path: 'a.txt' } })
      const picked = await ask('session/request_permission', {
        sessionId: p.sessionId,
        toolCall: { toolCallId: 'c1' },
        options: [{ optionId: 'always', kind: 'allow_always', name: '항상' }, { optionId: 'once', kind: 'allow_once', name: '한 번' }, { optionId: 'no', kind: 'reject_once', name: '거절' }],
      })
      const ok = picked?.outcome?.outcome === 'selected' && picked.outcome.optionId === 'once'
      update(p.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: text(ok ? `고름: ${picked.outcome.optionId}` : '거절됨') }] })
      return send({ id: msg.id, result: { stopReason: 'end_turn' } })
    }
    default:
      if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: 'Method not found' } })
  }
})
