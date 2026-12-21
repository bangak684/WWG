import { expect, test, vi } from 'vitest'
import { request } from 'node:http'
import { DEFAULT_TEAM } from '../shared/team-settings'
import type { EntryOp } from '../shared/types'
import { toolOf } from './acp'
import { AutoLead, visibleMessages } from './auto-lead'
import { TEAM_NAME } from './team-call'
import { startTeamHttp } from './team-http'
import { offerTeam, type TeamProposal } from './team-tool'

const make = () => new AutoLead('자료 조사',DEFAULT_TEAM)
const valid = (l: AutoLead): TeamProposal => ({
  wwg_ticket:l.id, mode:'inspect', tasks:[{ kind:'worker', title:'문서', task:'변경 기록을 확인', scope:['README.md'] }],
})
const tool = (id: string, name: string, input: unknown): EntryOp => ({ op:'add', entry:{ kind:'tool',id,name,input } })
const say = (text: string): EntryOp => ({ op:'add', entry:{ kind:'assistant',id:'msg',text } })
const attempt = (l: AutoLead, data: unknown = valid(l)) => offerTeam(p => l.propose(p),data)

test.each(['codex','deepseek','claude'])('도구 접수와 메시지가 어느 순서로 와도 한 번만 배정하고 인자는 숨긴다 · %s', agent => {
  const l = make()
  const args = valid(l)
  const server = 'wwg_team_0123456789ab'
  const raw = { kind:'execute',rawInput:{ server,tool:'delegate',arguments:args } }
  const call = agent === 'codex' ? toolOf(raw) : { name:agent === 'deepseek' ? '도구' : TEAM_NAME, input:args }
  const op = tool('id',call.name,call.input)
  if (agent === 'codex') {
    expect(call.name).toBe(TEAM_NAME)
    l.observe([op])
    l.observe([tool('guardian_assessment:1','도구',{ action:{ type:'mcpToolCall',server,toolName:'delegate' } })])
  }
  expect(attempt(l).isError).toBeUndefined()
  l.observe([op])
  expect(visibleMessages([op])).toMatchObject([{ entry:{ name:'팀 배정',input:{},decisionId:l.id } }])
  l.observe([say('자료를 확인하겠습니다.')])
  expect(attempt(l).isError).toBe(true)
  expect(l.decision()).toMatchObject({ id:l.id, board:{ inspect:true,tasks:[{ title:'문서' }] } })
  l.results([{ op:'result', toolId:'id',result:'취소',isError:true }])
  expect(l.decision()).toBeUndefined()
})

test('요청 번호 재사용, 취소, 틀린 범위와 권한 확장을 거절한다', () => {
  const l = make()
  const args = valid(l)
  for (const bad of [
    valid(make()), { ...args,mode:'anything' }, { ...args,agent:'codex' },
    { ...args,tasks:[{ ...args.tasks[0],scope:['../..'] }] },
    { ...args,tasks:[{ ...args.tasks[0],after:[1] }] },
    { ...args,tasks:[] }, { ...args,tasks:[{ ...args.tasks[0],agent:'claude' }] },
  ]) expect(attempt(l,bad).isError).toBe(true)
  expect(l.decision()).toBeUndefined()
  l.canceled = true
  expect(attempt(l).isError).toBe(true)
  expect(l.decision()).toBeUndefined()
})

test('도구 거절 뒤 본문으로 재시도하거나 실제 작업과 섞으면 실행하지 않는다', () => {
  for (const variant of ['거절','추가 실행','이미 실행','중복 호출','본문 후 호출','유사한 명령']) {
    const l = make()
    const input = valid(l)
    const text = say(l.marker + '\n' + JSON.stringify({ mode:input.mode,tasks:input.tasks }))
    if (variant === '이미 실행') l.observe([tool('edit','Edit',{})])
    if (variant === '본문 후 호출') l.observe([text])
    if (variant === '유사한 명령') {
      const call = toolOf({ kind:'execute', rawInput:{ server:'other',tool:'delegate',arguments:input } })
      expect(call.name).toBe('Bash')
      l.observe([tool('shell',call.name,call.input)])
    }
    l.observe([tool('request',TEAM_NAME,input)])
    if (variant === '거절') {
      l.results([{ op:'result',toolId:'request',isError:true,result:'거절' }])
      l.observe([text])
    } else attempt(l)
    if (variant === '추가 실행') l.observe([tool('read','Read',{})])
    if (variant === '중복 호출') l.observe([tool('request2',TEAM_NAME,input)])
    expect(l.decision(),variant).toBeUndefined()
  }
})

const headers = { 'Content-Type':'application/json', Accept:'application/json, text/event-stream' }
const post = (url: string, body: string, extra = {}) => fetch(url,{ method:'POST',headers:{ ...headers,...extra },body })
const rpc = (url: string, method: string, params: unknown = {}) => post(url,JSON.stringify({ jsonrpc:'2.0',id:1,method,params }))

test('두 대화의 루프백 서버는 경로와 도구를 분리하고, 브라우저·잘못된 호스트·대형 요청을 차단한다',async () => {
  const first = make(), second = make()
  const callback = vi.fn((input: TeamProposal) => first.propose(input))
  const a = await startTeamHttp(callback)
  const b = await startTeamHttp(input => second.propose(input))
  const { url } = a.config
  try {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[0-9a-f]{64}$/)
    expect(a.config.name).not.toBe(b.config.name)
    expect((await fetch(url)).status).toBe(405)
    expect((await post(url + '?x','{}')).status).toBe(403)
    expect((await post(url,'{}',{ Origin:'null' })).status).toBe(403)
    expect((await post(url,'{}',{ Origin:'http://localhost' })).status).toBe(403)
    const badHost = await new Promise<number | undefined>((resolve,reject) => {
      const req = request(url,{method:'POST',headers:{ Host:'example.com' }},res => {
        res.resume()
        resolve(res.statusCode)
      })
      req.on('error',reject)
      req.end('{}')
    })
    expect(badHost).toBe(403)
    expect((await post(url,'!')).status).toBe(400)
    expect((await post(url,'x'.repeat(128 * 1024 + 1))).status).toBe(413)
    const welcome = await rpc(url,'initialize',{ protocolVersion:'2025-06-18',capabilities:{},clientInfo:{ name:'wwg-test',version:'1' } })
    expect(await welcome.json()).toMatchObject({ result:{ serverInfo:{ name:a.config.name } } })
    const list = await rpc(url,'tools/list')
    expect(await list.json()).toMatchObject({ result:{ tools:[{ name:'delegate' }] } })
    const call = { name:'delegate',arguments:valid(first) }
    expect(await (await rpc(b.config.url,'tools/call',call)).json()).toMatchObject({ result:{ isError:true } })
    expect(second.decision()).toBeUndefined()
    expect(callback).not.toHaveBeenCalled()
    expect(await (await rpc(url,'tools/call',call)).json()).toMatchObject({ result:{ content:[{ text:expect.stringContaining('배정안') }] } })
    expect(callback).toHaveBeenCalledTimes(1)
    expect(first.decision()?.id).toBe(first.id)
    expect(await (await rpc(url,'tools/call',call)).json()).toMatchObject({ result:{ isError:true } })
  } finally {
    a.close()
    b.close()
    a.close()
  }
  await expect(post(url,'{}')).rejects.toThrow()
})

test('Codex 배정 검토는 사용자가 볼 수 있는 심사 결과만 남기고 다른 검토의 내용은 유지한다', () => {
  const id = 'guardian_assessment:12'
  const server = 'wwg_team_fedcba987654'
  const review = tool(id,'도구',{ action:{ type:'mcpToolCall',server,toolName:'delegate',arguments:{ wwg_ticket:'private' } } })
  const result: EntryOp = { op:'result',toolId:id,isError:true,result:'Status: Denied\nAction: MCP delegate on ' + server }
  const visible = visibleMessages([review,result])
  expect(visible).toMatchObject([{ entry:{ name:'팀 배정 심사',input:{} } },{ result:'팀 배정을 승인하지 않았습니다.' }])
  expect(JSON.stringify(visible)).not.toContain(server)
  const other = tool(id,'도구',{ action:{ type:'mcpToolCall',server:'custom',toolName:'delegate' } })
  expect(visibleMessages([other])).toEqual([other])
})

test('단독 처리 중 모델이 번호를 만들어 내도 내부 배정 인자나 연결할 카드가 생기지 않는다', () => {
  for (const wwg_ticket of ['',null,42,'12345678901234567890123456789012']) {
    const input = { wwg_ticket,mode:'implement',tasks:[{ title:'노출 금지' }] }
    const raw = [tool('h',TEAM_NAME,input),tool('d','도구',{ input }),tool('a','도구',{ arguments:input })]
    const safe = visibleMessages(raw)
    expect(safe).toHaveLength(3)
    expect(JSON.stringify(safe)).not.toMatch(/wwg_ticket|mcp__wwg_team|decisionId|노출 금지/)
    const run = make()
    run.observe(raw)
    expect(run.decision()).toBeUndefined()
  }
  const other = tool('other','Read',{ wwg_ticket:'user field' })
  expect(visibleMessages([other])).toEqual([other])
})

test('MCP가 배정 번호를 거절해도 내부 필드와 검증 형식은 기록에 노출하지 않는다', () => {
  const invalid: EntryOp = {
    op:'result', toolId:'call_122', isError:true,
    result:'Error: Input validation error: Invalid arguments for tool delegate: wwg_ticket: Invalid string: must match pattern /^[a-f0-9]{16}$/',
  }
  expect(visibleMessages([invalid])).toEqual([{ ...invalid,result:'현재 요청에 유효한 작업 배정 번호가 없어 팀을 시작하지 않았습니다.' }])
  const missing = tool('call_122',TEAM_NAME,{ tasks:[{ title:'원시 배정' }] })
  expect(visibleMessages([missing])).toEqual([tool('call_122','팀 배정',{})])
  const read = { ...invalid, result:'Read 오류 · wwg_ticket 파일을 찾을 수 없습니다.' }
  expect(visibleMessages([read])).toEqual([read])
  const sample = { ...invalid,isError:false }
  expect(visibleMessages([sample])).toEqual([sample])
})
