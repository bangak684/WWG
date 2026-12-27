// 테스트용 가짜 ACP 에이전트. 표준 입출력으로 한 줄에 하나씩 JSON-RPC를 주고받는다
import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
const text = (t) => ({ type: 'text', text: t })
// 모의 CLI 자체 기록은 프로젝트의 변경·검토 대상이 되지 않도록 추적 파일 옆에 둔다.
const historyFile = id => process.argv[2] + '.' + id
const waiting = new Map()
let next = 1000
let cost = 0
let effortRetry = false
if (process.argv[3] === 'ignore-stop') {
  process.on('SIGTERM', () => {})
  setTimeout(() => process.exit(0), 10_000) // 실패한 테스트도 프로세스를 남기지 않는다.
}
// 모델을 고를 수 있다고 알리는 에이전트(OpenCode 등)의 모양
const model = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'a/one', options: [{ value: 'a/one', name: 'a/One' }, { value: 'b/two', name: 'b/Two' }] }

const effort = { id: 'reasoning_effort', category: 'thought_level', type: 'select', currentValue: 'xhigh', options: [{ value: 'xhigh', name: 'Extra High' }, { value: 'deep', name: 'Deep' }] }
const codexMode = { id:'mode', category:'mode', type:'select', currentValue:'agent',
  options:[{ group:'sandbox-modes', options:['read-only','workspace-write','agent','agent-full-access'].map(value => ({ value, name:value })) }] }
const configOptions = () => process.argv[3] === 'codex-modes' ? [model, codexMode] : process.argv[3] === 'effort' && model.currentValue === 'a/one' ? [model, effort] : [model]
// 세션 모드(계획 모드 등)를 알리는 에이전트의 모양
const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: '기본' }, { id: 'plan', name: '계획' }] }
let offeredName
let offeredUrl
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
  if (process.argv[2]) appendFileSync(process.argv[2], JSON.stringify({ method: msg.method, clientVersion: p.clientInfo?.version, mcpServers: p.mcpServers, cwd: p.cwd && realpathSync(p.cwd), dir: process.cwd(), configId: p.configId, value: p.value, sessionId: p.sessionId,
    ...(['team','lifecycle'].includes(process.argv[3]) && p.prompt && { prompt: p.prompt.find(b => b.type === 'text')?.text ?? '',
      ...(process.argv[5] === 'packaged' && { images:p.prompt.filter(b => b.type === 'image').map(b => b.mimeType) }) }) }) + '\n')
  const nativeTeam = process.argv[3] === 'team' && process.argv[4] === 'native'
  if (nativeTeam && p.mcpServers?.length) [offeredName,offeredUrl] = [p.mcpServers[0].name,p.mcpServers[0].url]
  switch (msg.method) {
    case 'initialize':
      if (process.argv[3] === 'init-reply') return send({ id:msg.id, ...JSON.parse(process.argv[4]) })
      if (process.argv[5] === 'cold') await new Promise(resolve => setTimeout(resolve,110))
      if (['images', 'soak'].includes(process.argv[3])) return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } })
      if (nativeTeam || process.argv[3] === 'supportsHttp') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {
        loadSession: true, mcpCapabilities: { http: true }, ...(process.argv[5] === 'packaged' && { promptCapabilities: { image:true } }),
      } } })
      if (process.argv[3] === 'resume' || (process.argv[3] === 'team' && process.argv[4] === 'noReplay')) return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } })
      if (process.argv[3] === 'unsupported') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: null } } } })
      if (process.argv[3] === 'both') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } })
      return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    case 'session/new':
      if (process.argv[3] === 'early-updates') {
        update('other-session', { sessionUpdate:'agent_message_chunk', content:text('unrelated-secret') })
        update('other-session', { sessionUpdate:'config_option_update', configOptions:[{ ...model, options:[null] }] })
        const configOptions = process.argv[4] === 'absent' ? undefined : process.argv[4] === 'null' ? null :
          [process.argv[4] === 'broken' ? { ...model, options:[null] } : model]
        update('fake-1', { sessionUpdate:'config_option_update', configOptions })
        return send({ id:msg.id, result:{ sessionId:'fake-1' } })
      }
      if (process.argv[3] === 'oversized-model') {
        process.stdout.write('x'.repeat(8 * 1024 * 1024) + '\n')
        return send({ id:msg.id, result:{ sessionId:'fake-1', configOptions:configOptions() } })
      }
      if (process.argv[3] === 'model-reply') return send({ id: msg.id, result: { sessionId: 'fake-1', ...JSON.parse(process.argv[4]) } })
      if (process.argv[3] === 'supportsHttp' && p.mcpServers?.length) {
        offeredName = p.mcpServers[0].name
        if (process.argv[4] === 'old') return send({ id:msg.id,error:{ code:-32602,message:'HTTP MCP not supported' } })
        if (process.argv[4] === 'refuse') return send({ id:msg.id,error:{ code:-32602,message:'MCP not supported by policy: permission denied ' + p.mcpServers[0].url } })
      }
      if (process.argv[3] === 'soak') return send({ id: msg.id, result: { sessionId: 'soak-' + randomUUID(), configOptions: configOptions() } })
      if (process.argv[3] === 'team') return send({ id: msg.id, result: { sessionId: 'worker-' + (nativeTeam ? randomUUID() : process.pid), configOptions: configOptions() } })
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
      if (process.argv[3] === 'permission-idle') {
        const answer = await ask('session/request_permission', {
          sessionId:p.sessionId, toolCall:{ toolCallId:'idle', kind:'read', title:'Read a.txt' },
          options:[{ optionId:'once', kind:'allow_once', name:'한 번' }],
        })
        if (answer?.outcome?.outcome !== 'cancelled') return send({ id:msg.id,error:{ code:-32603,message:'대화 밖에서 권한을 허용했습니다' } })
      }
      const option = configOptions().find((o) => o.id === p.configId)
      if (!option?.options.flatMap(o=>o.options ?? [o]).some((o) => o.value === p.value)) return send({ id: msg.id, error: { code: -32602, message: '모르는 모델' } })
      if (p.value === 'agent-full-access' && process.argv[4] === 'reject-mode') return send({ id: msg.id, result: { configOptions: configOptions() } })
      if (process.argv[3] === 'effort' && process.argv[4] === 'retry-effort' && !effortRetry) {
        effortRetry = true
        return send({ id:msg.id, result:{} })
      }
      if (process.argv[3] === 'effort' && process.argv[4]?.startsWith('set-')) {
        const changed = { ...option, currentValue:p.value }
        const current = configOptions().map(o => o.id === changed.id ? changed : o)
        const reply = {
          'set-null': null,
          'set-empty': {},
          'set-bad': { configOptions:[changed,null] },
          'set-missing': { configOptions:current.filter(o => o.id !== changed.id) },
          'set-wrong': { sessionId:'foreign', configOptions:current },
          'set-id': { configOptions:[{ ...changed, id:'wrong-id' }] },
          'set-no-choice': { configOptions:[{ ...changed, options:[] }] },
          'set-duplicate': { configOptions:[changed,option] },
        }
        return send({ id:msg.id, result:reply[process.argv[4]] })
      }
      option.currentValue = p.value
      return send({ id: msg.id, result: { configOptions: configOptions() } })
    case 'session/resume':
      if (process.argv[3] === 'resume' && process.argv[4]) return send({ id:msg.id, result:JSON.parse(process.argv[4]) })
      return send({ id: msg.id, result: { configOptions: [{ ...model, options: [{ group: 'test', options: model.options }] }, effort] } })
    case 'session/load':
      if (process.argv[3] === 'load-reply') return send({ id:msg.id, result:JSON.parse(process.argv[4]) })
      if (process.argv[3] === 'early-updates') {
        update('other-session', { sessionUpdate:'agent_message_chunk', content:text('unrelated-secret') })
        update(p.sessionId, { sessionUpdate:'config_option_update', configOptions:[model, effort] })
      }
      if (process.argv[3] === 'supportsHttp' && p.mcpServers?.length) {
        const mode = process.argv[4]
        if (mode === 'foreign') update('other-session', { sessionUpdate:'agent_message_chunk', content:text('unrelated-secret') })
        if (mode === 'partial') update(p.sessionId, { sessionUpdate:'user_message_chunk', content:text('이전 질문') })
        const code = mode === 'login' ? 401 : mode === 'service' ? 503 : -32602
        return send({ id:msg.id, error:{ code, message:'HTTP MCP not supported' } })
      }
      if (nativeTeam && /^worker-[a-f0-9-]{36}$/.test(p.sessionId) && existsSync(historyFile(p.sessionId))) {
        for (const record of readFileSync(historyFile(p.sessionId),'utf8').trim().split('\n').map(line => JSON.parse(line))) {
          update(p.sessionId,{ sessionUpdate:'user_message_chunk',content:text(record.said) })
          update(p.sessionId,{ sessionUpdate:'agent_message_chunk',content:text(record.result) })
        }
      }
      if (process.argv[3] === 'repeat-crash') setTimeout(() => process.exit(3), 120)
      if (nativeTeam || ['soak', 'lifecycle', 'repeat-crash'].includes(process.argv[3])) return send({ id: msg.id, result: { configOptions: configOptions() } })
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
      const said = p.prompt?.find(b => b.type === 'text')?.text ?? ''
      if (process.argv[3] === 'prompt-session') {
        return send({ id:msg.id, result:{ sessionId:JSON.parse(process.argv[4]), stopReason:'end_turn', usage:{ inputTokens:123, outputTokens:45 } } })
      }
      if (process.argv[3] === 'permission-repeat') {
        const params = { sessionId:p.sessionId, toolCall:{ toolCallId:'edit-a', kind:'edit', title:'Edit a.txt' },
          options:[{ optionId:'once', kind:'allow_once', name:'한 번' }, { optionId:'no', kind:'reject_once', name:'거절' }] }
        const id = next++
        const answer = new Promise(resolve => waiting.set(id, resolve))
        const first = { jsonrpc:'2.0', id, method:'session/request_permission', params }
        const second = said === '충돌' ? { ...first, params:{ ...params, toolCall:{ toolCallId:'edit-b', kind:'edit', title:'Edit b.txt' } } } : first
        process.stdout.write(JSON.stringify(first) + '\n' + JSON.stringify(second) + '\n')
        const { outcome } = await answer
        update(p.sessionId, { sessionUpdate:'agent_message_chunk', content:text(outcome?.optionId ?? outcome?.outcome) })
        return send({ id:msg.id, result:{ stopReason:'end_turn' } })
      }
      if (process.argv[3] === 'permission-ids') {
        const outcomes = []
        for (const sessionId of [null, 0, '', false, 'other-session', p.sessionId]) {
          const answer = await ask('session/request_permission', {
            sessionId, toolCall: { toolCallId:'check-' + outcomes.length, kind:'read', title:'Read a.txt' },
            options:[{ optionId:'once', kind:'allow_once', name:'한 번' }],
          })
          outcomes.push(answer?.outcome?.outcome)
        }
        update(p.sessionId, { sessionUpdate:'agent_message_chunk', content:text(outcomes.join(',')) })
        return send({ id:msg.id, result:{ stopReason:'end_turn' } })
      }
      if (said !== '실시간' && ['lifecycle', 'repeat-crash'].includes(process.argv[3])) {
        if (said === '생각 중') {
          update(p.sessionId, { sessionUpdate: 'agent_thought_chunk', content: text('진단에 담지 않을 텍스트') })
          return
        }
        if (said === '중단 무시') {
          update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('부분 응답') })
          return
        }
        if (said === '유휴 종료') setTimeout(() => process.exit(3), 150)
        if (said === '실행 중 종료') return process.exit(3)
        if (said === '응답 시간 초과 뒤 종료') {
          process.stderr.write('ETIMEDOUT while refreshing credentials\nPlease log in if needed\n', () => process.exit(3))
          return
        }
        if (said === '상태 조회 지연') return send({ id:msg.id, error:{ code:-1, message:'Login status: 401 ms, connection reset by peer' } })
        if (said === '일시적 오류') return send({ id:msg.id, error:{ code:-1, message:'HTTP 503 network error (429 ms)' } })
        if (said === '인증 서비스 오류') return send({ id:msg.id, error:{ code:-1, message:'HTTP 503 while refreshing credentials (429 ms)' } })
        if (said === '인증 서비스 시간 초과') return send({ id:msg.id, error:{ code:-1, message:'authentication service timed out after 401 ms' } })
        if (said === '프록시 뒤 장애') return send({ id:msg.id, error:{ code:-1, message:'Please log in\r\nHTTP/1.1 200 Connection established\r\nHTTP/2 503' } })
        if (said === '프록시 뒤 만료') return send({ id:msg.id, error:{ code:-1, message:'HTTP/1.1 200 Connection established\r\nHTTP/2 401' } })
        if (said === '상태 코드 장애') return send({ id:msg.id, error:{ code:503, message:'Please log in' } })
        if (said === '상태 코드 만료') return send({ id:msg.id, error:{ code:-32603, data:{ statusCode:401 }, message:'remote response' } })
        if (said === '만료 오류') return send({ id:msg.id, error:{ code:-1, message:'Access token expired' } })
        if (said === '인증 오류') return send({ id:msg.id, error:{ code:-1, message:'HTTP 401 Unauthorized' } })
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(model.currentValue + ' ' + said) })
        return send({ id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 3 } } })
      }
      if (process.argv[3] === 'soak' && said.startsWith('soak-')) {
        if (said.endsWith('-permit')) {
          const result = await ask('session/request_permission', {
            sessionId: p.sessionId, toolCall: { toolCallId: 'repeat', title: '검사', kind: 'edit', rawInput: { path: 'fixture.txt' } },
            options: [{ optionId: 'once', kind: 'allow_once', name: '이번만' }, { optionId: 'no', kind: 'reject_once', name: '거절' }],
          })
          if (result?.outcome?.optionId === 'once') throw new Error('거절한 시험 요청을 허용했습니다.')
        }
        if (said.endsWith('-image') && !p.prompt.some(block => block.type === 'image' && block.mimeType === 'image/png')) throw new Error('이미지 블록이 없습니다.')
        if (process.argv[4] === 'deepseek') {
          const sample = (revision, kind, rest) => send({ method: '_wwg/tokens', params: { sessionId: p.sessionId, revision, kind, ...rest } })
          sample(1, 'start')
          sample(2, 'sample', { phase: 'reasoning', output: 1, at: 100 })
          sample(3, 'sample', { phase: 'answer', output: 5, at: 500 })
          sample(4, 'end', { seq: ++cost, output: 5, at: 500, first: 100, usage: { inputTokens: 20, outputTokens: 5, reasoningTokens: 1 } })
        }
        const reply = '응답 ' + said + ' 👍'
        for (const char of reply) update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(char) })
        return send({ id: msg.id, result: { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 5 } } })
      }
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
        if (!['estimated','acp-only'].includes(process.argv[4])) frame({ type: 'chunk', time: 1701, chunk: { type: 'usage', usage: { inputTokens: 19, cacheReadTokens: 5, outputTokens: 10, reasoningTokens: 6 } } })
        frame({ type: 'end', outcome: { kind: 'committed', seq: 8 } })
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text('답변') })
        update(p.sessionId, { sessionUpdate: 'usage_update', used: 4000, size: 128000 })
        if (process.argv[4] === 'estimated') return send({ id:msg.id, result:{ stopReason:'end_turn' } })
        // 마지막 ACP 합계에는 계측 플러그인이 알려 준 추론·캐시 세부값이 없다.
        return send({ id: msg.id, result: { stopReason:'end_turn', usage:{ inputTokens:24, outputTokens:10, totalTokens:34 } } })
      }
      if (process.argv[3] === 'team') {
        let result
        const packaged = process.argv[5] === 'packaged'
        const mark = said.match(/^WWG_TEAM_[0-9a-f]{16}$/m)?.[0]
        const question = said.split('</wwg-library>').at(-1).replace(/^\n사용자 요청\n/,'').trim()
        if (question.includes('호출을 글로 출력')) {
          for (const chunk of ['```fun', 'ction\n[{"na', 'me": "mcp__wwg_', 'team__delegate", "argu']) {
            update(p.sessionId, { sessionUpdate:'agent_message_chunk',content:text(chunk) })
          }
          result = 'ments": {"wwg_ticket":"failed-ticket","mode":"implement","tasks":[]}}]```<executable_end>'
        } else if (mark && question.includes('잘못된 배정')) {
          result = mark + '\n{"tasks":[]}'
        } else if (mark && !packaged && !question.includes('분담')) {
          result = '바로 답변 · ' + question
        } else if (mark || said.includes('이 세션의 리드')) {
          if (mark && question.includes('모델 경고')) {
            update(p.sessionId, { sessionUpdate:'notice', severity:'warning', title:'도구 미연결', description:'선택 도구를 건너뜁니다.' })
            update(p.sessionId, { sessionUpdate:'agent_message_chunk',
              content:text('Warning: Model metadata for `qa-model` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.\n\n') })
          }
          if (mark && question.includes('사전 확인')) {
            update(p.sessionId, { sessionUpdate:'agent_message_chunk', content:text('먼저 범위를 살펴보겠습니다.') })
            update(p.sessionId, { sessionUpdate:'tool_call', toolCallId:'precheck', kind:'read', status:'completed', rawInput:{ path:'core.txt' }, rawOutput:'확인' })
          }
          const useTool = mark && offeredUrl && (packaged || question.includes('도구로'))
          if (mark && !useTool) for (const chunk of ['WW', 'G_', mark.slice(4), '\n']) {
            update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(chunk) })
          }
          const inspect = question.includes('조사 분담')
          const target = path => question.includes('동시 승인 분담')
            ? { scope:['.'], ...(useTool && { writes:[path] }) }
            : { scope:[path] }
          result = JSON.stringify({ ...(mark && { mode: inspect ? 'inspect' : 'implement' }), tasks: [
            { kind: 'worker', title: packaged ? '검색 정렬' : '로직', task: packaged ? '최신 글이 먼저 오는지 확인' : '요약하기', ...target('core.txt') },
            { kind: 'front', title: packaged ? '결과 목록' : '화면', task: packaged ? '정렬된 순서대로 표시' : '표시하기', ...target('ui.txt') },
          ] })
          if (useTool) {
            const proposal = { wwg_ticket:mark.slice(9),...JSON.parse(result) }
            const id = randomUUID()
            update(p.sessionId,{sessionUpdate:'tool_call',toolCallId:id,kind:'execute',status:'in_progress',
              rawInput:{ server:offeredName,tool:'delegate',arguments:proposal }})
            const response = await fetch(offeredUrl,{
              method:'POST',signal:AbortSignal.timeout(4000),
              headers:{ 'Content-Type':'application/json',Accept:'application/json, text/event-stream' },
              body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'delegate',arguments:proposal}}),
            })
            const answer = await response.json()
            if (!answer.result || answer.result.isError) throw new Error('배정 오류')
            update(p.sessionId,{sessionUpdate:'tool_call_update',toolCallId:id,status:'completed',rawOutput:answer.result})
            result = '작업을 나눠 진행합니다.'
          }
        } else if (said.includes('WWG 자동 협업 종료')) {
          result = '팀 결과 정리 완료'
        } else if (said.includes('수정 범위 확인 단계')) {
          result = JSON.stringify({ writes:[said.includes('수정 대상 확인 · #1 ') ? 'core.txt' : 'ui.txt'] })
        } else if (said.includes('내 담당 조사')) {
          if (said.includes('쓰기 요청')) {
            const response = await ask('session/request_permission', {
              sessionId:p.sessionId, toolCall:{ toolCallId:'write', title:'Edit core.txt', kind:'edit' },
              options:[{ optionId:'once', kind:'allow_once', name:'한 번' }],
            })
            if (response.outcome?.outcome !== 'cancelled') throw new Error('조사에서 파일 변경이 허용되었습니다.')
          }
          result = '조사 근거 · ' + (said.includes('조사 범위 · core.txt') ? '동작' : '표시')
        } else if (said.includes('독립 조사 결과의 근거')) {
          const both = said.includes('조사 근거 · 동작') && said.includes('조사 근거 · 표시')
          result = '교차 검토 완료\nWWG_VERDICT: ' + (!both ? 'BLOCKED' : said.includes('상충하는 자료') ? 'FIX' : 'PASS')
        } else if (said.includes('내 담당 작업')) {
          if (said.includes('천천히 분담')) await new Promise(resolve => setTimeout(resolve, 700))
          if ((packaged || said.includes('승인 분담')) && (said.includes('수정 범위 · core.txt') || said.includes('동시 승인 분담'))) {
            const path = said.includes('수정 범위 · ui.txt') ? 'ui.txt' : 'core.txt'
            const check = await ask('session/request_permission', {
              sessionId: p.sessionId, toolCall: { toolCallId: 't1', title: 'Edit ' + path, kind: 'edit', rawInput: { path } },
              options: [{ optionId: 'once', kind: 'allow_once', name: '한 번' }, { optionId: 'no', kind: 'reject_once', name: '거절' }],
            })
            if (check?.outcome?.optionId !== 'once') return send({ id: msg.id, error: { code: -1, message: '수정 권한 거절' } })
          }
          if (said.includes('수정 범위 · core.txt')) appendFileSync('core.txt', nativeTeam ? 'real core change\n' : 'real core change')
          if (said.includes('수정 범위 · ui.txt')) appendFileSync('ui.txt', nativeTeam ? 'real ui change\n' : 'real ui change')
          result = '개별 구현자의 의견'
        } else if (said.includes('실제 변경을 독립적으로 검토')) {
          const ok = said.includes('+real core change') && said.includes('+real ui change') && !said.includes('개별 구현자의 의견')
          result = '변경 검토\nWWG_VERDICT: ' + (ok ? 'PASS' : 'BLOCKED')
        } else if (said.includes('WWG_VERDICT:')) {
          result = '테스트 완료\nWWG_VERDICT: PASS'
        } else {
          result = '직접 처리 · ' + question
        }
        if (nativeTeam && /^worker-[a-f0-9-]{36}$/.test(p.sessionId) && !offeredUrl)
          appendFileSync(historyFile(p.sessionId),JSON.stringify({ said,result }) + '\n')
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(result) })
        const stopReason = mark && question.includes('토큰 소진') ? 'max_tokens' :
          said.includes('검토 중단') && said.includes('실제 변경을 독립적으로 검토') ? 'refusal' : 'end_turn'
        return send({ id: msg.id, result: { stopReason, usage: { inputTokens: 200, outputTokens: 24 } } })
      }
      if (['images', 'files'].includes(process.argv[3])) {
        const blocks = p.prompt.map(b => b.type === 'image' ? [b.mimeType, b.data.length, b.data.slice(0, 10)].join(':') : b.text)
        update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: text(blocks.join(' | ')) })
        return send({ id: msg.id, result: { stopReason: 'end_turn' } })
      }
      if (process.argv[3] === 'supportsHttp') {
        if (process.argv[4] === 'permission') {
          const decisions = []
          for (const trial of ['own','ticket','mixed','other','shell','permanent']) {
            const once = trial === 'permanent' ? [] : [{ optionId:'yes',kind:'allow_once',name:'허용' }]
            const rawInput = trial === 'shell' ? { command:'echo ok' } : {
              server:trial === 'other' ? 'wwg_team_0123456789ab' : offeredName, tool:'delegate',
              arguments:{ wwg_ticket:trial === 'ticket' ? 'old' : 'valid' },
              ...(trial === 'mixed' && { command:'echo ok' }),
            }
            const reply = await ask('session/request_permission',{ sessionId:p.sessionId,
              toolCall:{ toolCallId:trial, kind:'execute', rawInput },
              options:[...once,{ optionId:'no',kind:'reject_once',name:'거부' },{ optionId:'always',kind:'allow_always',name:'항상' }],
            })
            decisions.push(reply?.outcome?.optionId ?? '취소')
          }
          update(p.sessionId,{ sessionUpdate:'agent_message_chunk',content:text(decisions.join(',')) })
          return send({ id:msg.id,result:{ stopReason:'end_turn' } })
        }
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
      if (said === '빈 토큰 보고' || said === '합계 토큰 보고') {
        update(p.sessionId, { sessionUpdate:'usage_update', usage:{ inputTokens:20, outputTokens:7, cachedReadTokens:3 } })
        update(p.sessionId, { sessionUpdate:'agent_message_chunk', content:text('예상한 답변입니다.') })
        const usage = said === '빈 토큰 보고' ? { inputTokens:0, outputTokens:0 } : { totalTokens:30 }
        return send({ id:msg.id, result:{ stopReason:'end_turn', usage } })
      }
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
