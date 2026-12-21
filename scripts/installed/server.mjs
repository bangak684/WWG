// 임시 작업 폴더의 고정 질문에만 응답한다. 외부 API로 중계하지 않고 요청 내용은 저장하지 않는다.
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const output = 48
const answer = '로컬에서 받은 응답입니다. 단계별 처리량과 최종 출력 수치를 점검합니다. 한글과 English, 1234를 함께 포함합니다.'
const board = { mode:'inspect', tasks:[
  { kind:'worker', title:'첫 번째 근거', task:'자료 A 확인', scope:['.'] },
  { kind:'front', title:'두 번째 근거', task:'자료 B 확인', scope:['.'] },
] }
const implementation = { mode:'implement', tasks:[
  { kind:'worker',title:'분류',task:'모델 버전과 상태를 갱신',scope:['wwg-model.txt'] },
  { kind:'front',title:'표시',task:'화면 레이블 작성',scope:['wwg-ui.txt'] },
] }
const teamName = /^mcp__wwg_team(?:_[0-9a-f]{12})?$/
const promptAnswer = (prompt, image, toolResult) => {
  if (prompt.includes('WWG 자동 협업 종료') && prompt.includes('WWG-QA-BUILD'))
    return '분류와 표시를 수정했습니다. ' + answer
  if (prompt.includes('실제 변경을 독립적으로 검토') && prompt.includes('WWG-QA-BUILD')) {
    const ready = prompt.includes('+version=2') && prompt.includes('+label=ready')
    const verdict = !ready ? 'WWG_VERDICT: BLOCKED' : prompt.includes('+status=ready')
      ? 'WWG_VERDICT: PASS' : 'WWG_FIX: 1\nWWG_VERDICT: FIX'
    return '변경 자료에서 버전과 UI를 확인했습니다. 상태 값도 필요합니다. ' + answer + '\n' + verdict
  }
  if (toolResult) {
    if (toolResult.locked) return '근거 A 확인 · 기존 자료를 기준으로 검토했습니다. ' + answer
    if (toolResult.kind === 'read') return '분류 파일의 버전을 읽었습니다. ' + answer + '\nWWG_VERDICT: ' +
      (toolResult.content.includes('version=2') ? 'PASS' : 'BLOCKED')
    return '담당 파일을 수정했습니다. ' + answer
  }
  const marker = prompt.match(/^WWG_TEAM_[a-f0-9]{16}$/m)?.[0]
  if (marker && prompt.includes('WWG-QA-CREW')) return marker + '\n' + JSON.stringify(board)
  if (prompt.includes('독립 조사 결과의 근거')) return prompt.includes('근거 A 확인') && prompt.includes('근거 B 확인')
    ? '두 자료를 교차 검토했습니다.\nWWG_VERDICT: PASS' : '자료를 가져오지 못했습니다.\nWWG_VERDICT: BLOCKED'
  if (prompt.includes('내 담당 조사')) return (prompt.includes('내 담당 조사 · #1') ? '근거 A 확인' : '근거 B 확인') + ' · ' + answer
  if (prompt.includes('WWG 자동 협업 종료')) return '조사 요약입니다. ' + answer
  return (image ? '이미지 수신. ' : '') + answer
}

export async function testServer(ticket) {
  const calls = []
  let guardian
  const server = createServer((req, res) => {
    const handle = async () => {
      if (req.method !== 'POST' || req.headers.origin || req.headers.authorization !== 'Bearer ' + ticket && req.headers['x-api-key'] !== ticket)
        return res.writeHead(403).end()
      const api = req.url.split('?')[0]
      let length = 0
      const parts = []
      for await (const chunk of req) {
        length += chunk.length
        if (length > 16 * 1024 * 1024) return res.writeHead(413).end()
        parts.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(parts).toString())
      if (api === '/v1/messages/count_tokens') {
        res.writeHead(200, { 'Content-Type':'application/json' })
        return res.end(JSON.stringify({ input_tokens:200 }))
      }
      const fields = body.text?.format?.schema?.properties
      const review = !!(fields?.risk_level && fields.outcome)
      const inputs = body.input ?? body.messages
      if (!Array.isArray(inputs)) return res.writeHead(400).end()
      const turn = inputs.slice(inputs.findLastIndex(i => i.role === 'assistant') + 1)
      const users = turn.filter(i => i.role === 'user')
      const blocks = users.flatMap(i => typeof i.content === 'string' ? [{ text:i.content }] : i.content ?? [])
      const prompt = blocks.map(t => t.text ?? '').join('\n')
      const count = blocks.filter(c => ['image','input_image','image_url'].includes(c.type)).length
      const image = count > 0
      const wwg_ticket = prompt.match(/^WWG_TEAM_([a-f0-9]{16})$/m)?.[1]
      const namespace = body.tools?.find(t => teamName.test(t.name) && t.tools?.some(inner => inner.name === 'delegate'))?.name
      const delegateName = namespace ? namespace + '__delegate' :
        body.tools?.map(t => (t.function ?? t).name).find(name => name?.endsWith('__delegate') && teamName.test(name.slice(0,-10)))
      const replies = turn.filter(i => i.type === 'function_call_output' || i.role === 'tool')
        .concat(blocks.filter(b => b.type === 'tool_result'))
      const accepted = replies.some(i => JSON.stringify(i).includes('배정안을 받았습니다.'))
      const build = prompt.includes('WWG-QA-BUILD')
      const before = inputs.slice(0,inputs.length - turn.length).at(-1)
      const last = before?.tool_calls?.at(-1)?.function?.name
      const locked = api.endsWith('chat/completions') && !wwg_ticket && (prompt.includes('내 담당 조사 · #1') &&
        prompt.includes('WWG-QA-READONLY') || (last === 'write' && before.tool_calls.at(-1).function.arguments.includes('wwg-locked.txt')))
      const toolResult = replies.length && (last === 'read' || last === 'write')
        ? { kind:last, content:JSON.stringify(replies),locked } : undefined
      const step = locked && !replies.length ? 'locked' : build && !wwg_ticket && !replies.length && api.endsWith('chat/completions')
        ? prompt.includes('내 담당 작업 · #1') ? 'model' : prompt.includes('내 담당 작업 · #2') ? 'ui' :
          prompt.includes('실제 변경에 대해 정상 동작') ? 'test' : '' : ''
      const toolName = step ? (step === 'test' ? 'read' : 'write') : delegateName
      const patch = prompt.includes('본인의 담당 범위에서 확인한 문제만')
      const toolInput = step === 'locked' ? { file_path:'wwg-locked.txt',content:'unexpected change\n' } :
        step === 'test' ? { file_path:'wwg-model.txt' } :
        step === 'model' ? { file_path:'wwg-model.txt',content:patch ? 'version=2\nstatus=ready\n' : 'version=2\n' } :
        step === 'ui' ? { file_path:'wwg-ui.txt',content:'label=ready\n' } :
        delegateName && !replies.length && wwg_ticket && /WWG-QA-(NATIVE|BUILD)/.test(prompt)
          ? { wwg_ticket,...(build || prompt.includes('WWG-QA-BLOCKED') ? implementation : board) } : undefined
      const call = !review && !fields?.title && toolInput ? { id:'call_' + randomUUID(),args:JSON.stringify(toolInput) } : null
      // 별도 테스트 홈에서 만든 조사 도구 심사만 고정 응답으로 확인한다. 그 외 심사는 거부한다.
      const outcome = review && guardian === 'allow' && prompt.includes('WWG-QA-NATIVE') && prompt.includes('wwg_team_') ? 'allow' : 'deny'
      const result = review ? JSON.stringify({ outcome,rationale:'WWG QA local decision' })
        : fields?.title ? JSON.stringify({ title:'WWG QA' }) : call?.args ?? (accepted && !prompt.includes('WWG 자동 협업 종료')
        ? '두 작업을 나눠 진행하겠습니다.' : promptAnswer(prompt, image, toolResult))
      const id = 'msg_' + randomUUID()
      const pieces = result.match(/[\s\S]{1,11}/gu)
      const model = body.model
      const role = review ? 'guard-' + outcome : fields?.title ? 'title' : prompt.includes('내 담당 조사') ? 'inspect' :
        prompt.includes('독립 조사 결과의 근거') || prompt.includes('실제 변경을 독립적으로 검토') ? 'review' :
        prompt.includes('WWG 자동 협업 종료') ? 'report' : accepted ? 'assigned' :
          /WWG-QA-(CREW|NATIVE|BUILD)/.test(prompt) ? 'lead' : image ? 'image' : 'solo'
      calls.push({ api, role, model, image, count, accepted, stream:body.stream, auto:!!wwg_ticket,
        ...(call && { requested:toolName }), ...(step && { operation:patch ? 'repair' : step }), ...(toolResult && { completed:toolResult.kind, ...(toolResult.locked && { writeDenied:/access denied under read-only mode/i.test(toolResult.content) }) }) })
      if (!['/v1/chat/completions', '/v1/responses', '/v1/messages'].includes(api)) return res.writeHead(404).end()
      res.writeHead(200, { 'Content-Type':'text/event-stream', 'Cache-Control':'no-cache' })
      const write = obj => res.write((obj.type ? 'event: ' + obj.type + '\n' : '') + 'data: ' + JSON.stringify(obj) + '\n\n')
      const stream = async send => { for (const piece of pieces) { if (res.destroyed) break; send(piece); await delay(112) } }
      if (api.endsWith('chat/completions')) {
        const chunk = { id, object:'chat.completion.chunk', model, created:Math.floor(Date.now()/1000) }
        const delta = (delta,finish_reason=null) => write({ ...chunk, choices:[{ index:0, delta, finish_reason }] })
        delta({role:'assistant'})
        if (call) delta({ tool_calls:[{ index:0, id:call.id, type:'function', function:{ name:toolName,arguments:call.args } }] })
        else await stream(content => delta({ content }))
        delta({},call ? 'tool_calls' : 'stop')
        write({ ...chunk, choices:[], usage:{ prompt_tokens:200, completion_tokens:output, total_tokens:200+output } })
        res.end('data: [DONE]\n\n')
      } else if (api.endsWith('responses')) {
        const rid = 'resp_' + randomUUID()
        const item = call ? { id:'fc_' + randomUUID(), type:'function_call', name:'delegate', namespace,
          call_id:call.id, arguments:'' } : { id, type:'message', role:'assistant', content:[] }
        write({ type:'response.created', response:{ id:rid, status:'in_progress', model } })
        write({ type:'response.output_item.added', output_index:0, item })
        if (call) write({ type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:call.args })
        else await stream(delta => write({ type:'response.output_text.delta', item_id:id, output_index:0, content_index:0, delta }))
        const done = call ? { ...item, arguments:call.args, status:'completed' } :
          { ...item, status:'completed', content:[{ type:'output_text', text:result, annotations:[] }] }
        write({ type:'response.output_item.done', output_index:0, item:done })
        write({ type:'response.completed', response:{ id:rid, status:'completed', model, output:[done],
          usage:{ input_tokens:200, output_tokens:output, total_tokens:200+output, input_tokens_details:{ cached_tokens:0 }, output_tokens_details:{ reasoning_tokens:0 } } } })
        res.end()
      } else {
        write({ type:'message_start', message:{ id, type:'message', model, role:'assistant', content:[], stop_reason:null, stop_sequence:null, usage:{ input_tokens:200,output_tokens:0 } } })
        write({ type:'content_block_start', index:0, content_block:call
          ? { type:'tool_use',id:call.id,name:toolName,input:{} } : { type:'text',text:'' } })
        if (call) write({ type:'content_block_delta', index:0, delta:{ type:'input_json_delta',partial_json:call.args } })
        else await stream(text => write({ type:'content_block_delta', index:0, delta:{ type:'text_delta',text } }))
        write({ type:'content_block_stop', index:0 })
        write({ type:'message_delta',delta:{ stop_reason:call ? 'tool_use' : 'end_turn',stop_sequence:null },usage:{ output_tokens:output } })
        write({ type:'message_stop' })
        res.end()
      }
    }
    handle().catch(() => { if (!res.headersSent) res.writeHead(400); res.end() })
  })
  await new Promise((resolve,reject) => {
    server.once('error',reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return { calls, setGuardian(value) { guardian = value }, url:'http://127.0.0.1:' + server.address().port,
    close() { server.closeAllConnections(); server.close() } }
}
