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

const effort = { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: 'xhigh', options: [{ value: 'xhigh', name: 'Extra High' }, { value: 'deep', name: 'Deep' }] }
const codexMode = { id:'mode', category:'mode', type:'select', currentValue:'agent',
  options:[{ group:'sandbox-modes', options:['read-only','workspace-write','agent','agent-full-access'].map(value => ({ value, name:value })) }] }
const configOptions = () => process.argv[3] === 'codex-modes' ? [model, codexMode] : process.argv[3] === 'effort' && model.currentValue === 'a/one' ? [model, effort] : [model]
// 세션 모드(계획 모드 등)를 알리는 에이전트의 모양
const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: '기본' }, { id: 'plan', name: '계획' }] }
const modeResult = () => process.argv[3] === 'modes' ? { modes } : {}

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
  if (process.argv[2]) appendFileSync(process.argv[2], JSON.stringify({ method: msg.method, clientVersion: p.clientInfo?.version, mcpServers: p.mcpServers, cwd: p.cwd && realpathSync(p.cwd), dir: process.cwd(), configId: p.configId, value: p.value, sessionId: p.sessionId }) + '\n')
  switch (msg.method) {
    case 'initialize':
      if (process.argv[3] === 'images') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } })
      if (process.argv[3] === 'supportsHttp') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } } })
      if (process.argv[3] === 'resume') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } })
      if (process.argv[3] === 'unsupported') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: null } } } })
      if (process.argv[3] === 'both') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } })
      return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    case 'session/new':
      if (process.argv[3] === 'team') return send({ id: msg.id, result: { sessionId: 'worker-' + process.pid, configOptions: configOptions() } })
      if (process.argv[3] === 'legacy-models') return send({ id:msg.id,result:{sessionId:'fake-1',models:{
        currentModelId:'a/one',availableModels:model.options.map(o=>({ modelId:o.value, name:o.name })),
      }}})
      if (process.argv[3] === 'permission') {
        const answer = await ask('session/request_permission', {
          toolCall: { toolCallId: 'probe', kind: 'read', title: 'Read a.txt', rawInput: { path: 'a.txt' } },
          options: [{ optionId: 'once', kind: 'allow_once', name: '한 번' }],
        })
        if (answer?.outcome?.outcome !== 'cancelled') return send({ id: msg.id, error: { code: -32603, message: '목록 조회에서 권한을 허용했습니다' } })
      }
      if (process.argv[3] === 'empty') return send({ id: msg.id, result: { sessionId: 'fake-1' } })
      if (process.argv[3] === 'login') return send({ id: msg.id, error: { code: -32000, message: 'Authentication required' } })
      return send({ id: msg.id, result: { sessionId: 'fake-1', configOptions: configOptions(), ...modeResult() } })
    case 'session/set_mode':
      if (process.argv[3] !== 'modes' || !modes.availableModes.some((m) => m.id === p.modeId)) return send({ id: msg.id, error: { code: -32602, message: '모르는 모드' } })
      modes.currentModeId = p.modeId
      update(p.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: p.modeId })
      return send({ id: msg.id, result: {} })
    case 'session/set_model':
      if (process.argv[3] !== 'legacy-models' || p.modelId !== 'b/two') return send({id:msg.id,error:{code:-32602,message:'모델 오류'}})
      return send({id:msg.id,result:{}})
    case 'session/set_config_option':
      const option = configOptions().find((o) => o.id === p.configId)
      if (!option?.options.flatMap(o=>o.options ?? [o]).some((o) => o.value === p.value)) return send({ id: msg.id, error: { code: -32602, message: '모르는 모델' } })
      if (p.value === 'agent-full-access' && process.argv[4] === 'reject-mode') return send({ id: msg.id, result: { configOptions: configOptions() } })
      option.currentValue = p.value
      return send({ id: msg.id, result: { configOptions: configOptions() } })
    case 'session/resume':
      return send({ id: msg.id, result: { configOptions: [{ ...model, options: [{ group: 'test', options: model.options }] }, effort] } })
    case 'session/load':
      if (process.argv[3] === 'codex-modes') return send({id:msg.id,result:{configOptions:configOptions()}})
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
      if (process.argv[3] === 'dsh-stream') {
        // 하네스의 일시적 이벤트를 실제 WWG 플러그인에 넣고 표준 ACP 본문은 맨 끝에만 보낸다.
        const { apply } = await import('../../../resources/dsh-meter/meter.mjs')
        const agent = { session: { id: p.sessionId } }
        let stream
        apply({ on(name, handler) { if (name === 'agent/assistant-stream') stream = handler } })
        let revision = 0
        const frame = data => stream({ agent, frame: { attemptId: 'first', revision: ++revision, ...data } })
        frame({ type: 'start', turn: 1, step: 1 })
        frame({ type: 'chunk', time: 1000, chunk: { type: 'reasoning-delta', text: 'private-sample' } })
        frame({ type: 'chunk', time: 1400, chunk: { type: 'tool-call-delta', argumentsDelta: 'private-input' } })
        frame({ type: 'chunk', time: 1700, chunk: { type: 'text-delta', text: '답변' } })
        frame({ type: 'chunk', time: 1701, chunk: { type: 'usage', usage: { inputTokens: 19, cacheReadTokens: 5, outputTokens: 10, reasoningTokens: 6 } } })
        frame({ type: 'end', outcome: { kind: 'committed', seq: 8 } })
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('답변') })
        update(p.sessionId, { sessionUpdate: 'usage_update', used: 4000, size: 128000 })
        return send({ id: msg.id, result: { stopReason: 'end_turn' } })
      }
      if (process.argv[3] === 'team') {
        let result
        if (said.includes('이 세션의 리드')) {
          result = JSON.stringify({ tasks: [
            { kind: 'worker', title: '로직', task: '요약하기', scope: ['core.txt'] },
            { kind: 'front', title: '화면', task: '표시하기', scope: ['ui.txt'] },
          ] })
        } else if (said.includes('WWG 자동 협업 종료')) {
          result = '팀 결과 정리 완료'
        } else if (said.includes('내 담당 작업')) {
          if (said.includes('수정 범위 · core.txt')) appendFileSync('core.txt', 'real core change')
          if (said.includes('수정 범위 · ui.txt')) appendFileSync('ui.txt', 'real ui change')
          result = '개별 구현자의 의견'
        } else if (said.includes('실제 변경을 독립적으로 검토')) {
          const ok = said.includes('+real core change') && said.includes('+real ui change') && !said.includes('개별 구현자의 의견')
          result = '변경 검토\nWWG_VERDICT: ' + (ok ? 'PASS' : 'BLOCKED')
        } else {
          result = '테스트 완료\nWWG_VERDICT: PASS'
        }
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(result) })
        return send({ id: msg.id, result: { stopReason: 'end_turn' } })
      }
      if (['images', 'files'].includes(process.argv[3])) {
        const blocks = p.prompt.map(b => b.type === 'image' ? [b.mimeType, b.data.length, b.data.slice(0, 10)].join(':') : b.text)
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(blocks.join(' | ')) })
        return send({ id: msg.id, result: { stopReason: 'end_turn' } })
      }
      if (process.argv[3] === 'supportsHttp') {
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('받은 글 ' + said) })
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
      if (said === '연속 수정') {
        const second = await ask('session/request_permission', {
          sessionId: p.sessionId, toolCall: { toolCallId: 'c2', title: 'Edit b.txt', kind: 'edit', rawInput: { path: 'b.txt' } },
          options: [{ optionId: 'once', kind: 'allow_once', name: '한 번' }, { optionId: 'no', kind: 'reject_once', name: '거절' }],
        })
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('두 번째 선택 ' + second?.outcome?.optionId) })
      }
      return send({ id: msg.id, result: { stopReason: 'end_turn' } })
    }
    default:
      if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: 'Method not found' } })
  }
})
