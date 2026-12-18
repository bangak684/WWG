import { expect, test, vi } from 'vitest'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coralBridge } from './coral'

const model = 'deepseek-v4.1-flash-value'
const secret = 'cb_example_subscription'
const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(),'wwg-coral-'))
  const vault = { available:async()=>true, encrypt:async(text:string)=>Buffer.from(text), decrypt:async(b:Buffer)=>b.toString() }
  let inFlight = 0, peak = 0
  const request = vi.fn(async (url: unknown, opts?:RequestInit) => {
    expect(opts?.redirect).toBe('error')
    expect(new Headers(opts?.headers).get('authorization')).toBe('Bearer '+secret)
    if (url==='https://inference.coralbricks.ai/v1/models') return Response.json({data:[{id:model},{id:'other-fast'}]})
    expect(url).toBe('https://inference.coralbricks.ai/v1/chat/completions')
    peak = Math.max(peak, ++inFlight)
    await new Promise(resolve => setTimeout(resolve,15))
    inFlight--
    return new Response('data: [DONE]\n\n',{ headers:{'Content-Type':'text/event-stream'} })
  })
  const bridge=coralBridge(dir,vault,request,async()=>secret)
  return { bridge, dir, peak:()=>peak, request }
}
test('OMP 연결을 키 없이 저장하고 두 CLI에만 로컬 주소를 전달한다', async()=>{
  const { bridge,dir }=fixture()
  try {
    const state=await bridge.connect({source:'omp'})
    expect(state.models).toEqual(['DeepSeek V4.1 Flash'])
    expect(state.omp).toBe(true)
    const file=join(dir,'coral-key.json')
    expect(JSON.parse(readFileSync(file,'utf8'))).toEqual({source:'omp',models:[model]})
    bridge.close()
    await bridge.restore()
    expect(bridge.state().connected).toBe(true)
    const dsh=bridge.launch({id:'deepseek',name:'dsh',command:'dsh',args:['acp']},{})
    expect(dsh.args[1]).toBe('--patch')
    expect(readFileSync(dsh.args[2],'utf8')).not.toContain(secret)
    expect(JSON.stringify(dsh)).not.toContain(secret)
    expect(bridge.launch({id:'deepseek',name:'dsh',command:'another',args:['acp']},{}).env).toEqual({})
    await bridge.connect(null)
    expect(existsSync(file)).toBe(false)
  } finally { bridge.close() }
})
test('구독 요청은 한 번에 하나, 올바른 인증과 허용된 모델만 전달한다',async()=>{
  const {bridge,request,peak}=fixture()
  try {
    await bridge.connect(secret)
    const {env}=bridge.launch({id:'opencode',name:'OC',command:'opencode',args:['acp']},{})
    expect(JSON.stringify(env)).not.toContain(secret)
    const url=JSON.parse(env.OPENCODE_CONFIG_CONTENT!).providers['wwg-coralbricks'].settings.baseURL+'/chat/completions'
    const send=(id:string,key=env.WWG_CORAL_LOCAL)=>fetch(url,{method:'POST',headers:{Authorization:'Bearer '+key},body:JSON.stringify({model:id})})
    expect((await send(model,'bad')).status).toBe(403)
    expect((await send('other-fast')).status).toBe(403)
    const replies=await Promise.all([send(model),send(model)])
    expect(await Promise.all(replies.map(r=>r.text()))).toEqual(['data: [DONE]\n\n','data: [DONE]\n\n'])
    expect(peak()).toBe(1)
    expect(request).toHaveBeenCalledTimes(3)
  } finally { bridge.close() }
})
