// 테스트용 가짜 ACP 에이전트. 표준 입출력으로 한 줄에 하나씩 JSON-RPC를 주고받는다
import { appendFileSync, realpathSync } from 'node:fs'
import { createInterface } from 'node:readline'

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
const text = (t) => ({ type: 'text', text: t })
const waiting = new Map()
let next = 1000
let cost = 0
let dotServer
// 모델을 고를 수 있다고 알리는 에이전트(OpenCode 등)의 모양
const model = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'a/one', options: [{ value: 'a/one', name: 'a/One' }, { value: 'b/two', name: 'b/Two' }] }

const effort = { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: 'xhigh', options: [{ value: 'xhigh', name: 'Extra High' }, { value: 'deep', name: 'Deep' }] }
const configOptions = () => process.argv[3] === 'effort' && model.currentValue === 'a/one' ? [model, effort] : [model]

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
  if (process.argv[2]) appendFileSync(process.argv[2], JSON.stringify({ method: msg.method, clientVersion: p.clientInfo?.version, cwd: p.cwd && realpathSync(p.cwd), dir: process.cwd(), configId: p.configId, value: p.value, sessionId: p.sessionId }) + '\n')
  if (p.mcpServers) dotServer = p.mcpServers.find((s) => s.type === 'http' && s.name === 'wwg_dot')
  switch (msg.method) {
    case 'initialize':
      if (process.argv[3] === 'images') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } })
      if (process.argv[3] === 'dot') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } } })
      if (process.argv[3] === 'resume') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } })
      if (process.argv[3] === 'unsupported') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: null } } } })
      if (process.argv[3] === 'both') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } })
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
      return send({ id: msg.id, result: { sessionId: 'fake-1', configOptions: configOptions() } })
    case 'session/set_config_option':
      const option = configOptions().find((o) => o.id === p.configId)
      if (!option?.options.some((o) => o.value === p.value)) return send({ id: msg.id, error: { code: -32602, message: '모르는 모델' } })
      option.currentValue = p.value
      return send({ id: msg.id, result: { configOptions: configOptions() } })
    case 'session/resume':
      return send({ id: msg.id, result: { configOptions: [{ ...model, options: [{ group: 'test', options: model.options }] }, effort] } })
    case 'session/load':
      update(p.sessionId, { sessionUpdate: 'user_message_chunk', content: text('지난 질문') })
      if (process.argv[3] === 'replay-images') {
        // codex-acp 2.15.0이 session/load에서 보내는 이미지 한 장당 하나의 텍스트 블록.
        for (const value of ['YWJj', 'ZGVm']) {
          update(p.sessionId, { sessionUpdate: 'user_message_chunk', content: text('[@image](data:image/png;base64,' + value.repeat(65536) + ')') })
        }
        for (let i = 0; i < 8; i++) {
          update(p.sessionId, { sessionUpdate: 'tool_call', toolCallId: 'read-' + i, kind: 'read', status: 'completed', rawOutput: '읽음' })
        }
      }
      update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('지난 답') })
      return send({ id: msg.id, result: process.argv[3] === 'effort' ? { configOptions: configOptions() } : null })
    case 'session/prompt': {
      const said = p.prompt?.[0]?.text ?? ''
      if (['images', 'files'].includes(process.argv[3])) {
        const blocks = p.prompt.map(b => b.type === 'image' ? [b.mimeType, b.data.length, b.data.slice(0, 10)].join(':') : b.text)
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(blocks.join(' | ')) })
        return send({ id: msg.id, result: { stopReason: 'end_turn' } })
      }
      if (process.argv[3] === 'dot') {
        const call = async (name, args) => {
          const response = await fetch(dotServer.url, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
          })
          const rpc = await response.json()
          return rpc.result.isError ? null : JSON.parse(rpc.result.content[0].text)
        }
        let report = '도구 없음'
        if (dotServer) {
          const batch = await call('dispatch_tasks', { tasks: [{ prompt: '문서 검토' }] })
          report = batch ? '권한 있음' : '권한 없음'
          if (batch && said.includes('wwg_dot') && said.includes('get_batch_status')) {
            for (let i = 0; i < 3; i++) {
              const [job] = await call('get_batch_status', { batch_id: batch.batch_id, wait_seconds: 1 })
              if (job.answer) { report = '종합 ' + job.answer; break }
            }
          }
        }
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(report) })
        return send({ id: msg.id, result: { stopReason: 'end_turn' } })
      }
      if (process.argv[3] === 'compact' || process.argv[3] === 'native') {
        if (process.argv[3] === 'compact') update(p.sessionId, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: '압축' }] })
        const used = said === '/compact' ? 12345 : said === '경계 전' ? 399999 : 400000
        update(p.sessionId, { sessionUpdate: 'usage_update', used, size: 1000000 })
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('받음 ' + said) })
        return send({ id: msg.id, result: { stopReason: 'end_turn' } })
      }
      if (said === '죽어') process.exit(3)
      if (said === '실시간') {
        update(p.sessionId, { sessionUpdate: 'usage_update', used: 123456, size: 1000000, usage: { inputTokens: 20, outputTokens: 3 } })
        update('foreign-session', { sessionUpdate: 'usage_update', used: 1, size: 2, usage: { inputTokens: 9000, outputTokens: 1 } })
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('응답을 작성') })
        await new Promise(resolve => setTimeout(resolve, 200))
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('했습니다.') })
        return send({ id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 8, thoughtTokens: 3 } } })
      }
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
