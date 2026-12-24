import { expect, test, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync, statSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coralBridge } from './coral'
import { coralRef, dshCoral } from './harness-keys'

const model = 'deepseek-v4.1-flash-value'
const secret = 'cb_example_subscription'
const fixture = () => {
  const dir = mkdtempSync(join(tmpdir(),'wwg-coral-'))
  const vault = { available:vi.fn(async()=>true), encrypt:vi.fn(async(text:string)=>Buffer.from(text)), decrypt:vi.fn(async(b:Buffer)=>b.toString()) }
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
  const bridge=coralBridge(dir,vault,join(dir,'.dsh'),request,async()=>secret)
  return { bridge, dir, vault, peak:()=>peak, request }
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
test('Abliterated 모델별 추론 강도를 DSH와 OpenCode에 전달하고 재시작 때도 복원한다', async () => {
  const { bridge, request } = fixture()
  const flash = 'deepseek-v4.1-flash-abliterated-value'
  const qwen = 'qwen4-35b-a3b-abliterated-value'
  const other = 'qwen4-35b-a3b-value'
  const flashLevels = { off: 'none', low: 'low', high: 'high', max: 'max' }
  const qwenLevels = { off: 'none', high: 'high', max: 'max' }
  request.mockResolvedValueOnce(Response.json({ data: [model, flash, qwen, other].map(id => ({ id })) }))
  const check = () => {
    const dsh = bridge.launch({ id: 'deepseek', name: 'DSH', command: 'dsh', args: ['acp'] }, {})
    const patch = JSON.parse(readFileSync(dsh.args[2], 'utf8'))
    const models = patch[0].config.providers['wwg-coralbricks'].models
    const oc = bridge.launch({ id: 'opencode', name: 'OC', command: 'opencode', args: ['acp'] }, {})
    const config = JSON.parse(oc.env.OPENCODE_CONFIG_CONTENT!).providers['wwg-coralbricks'].models
    for (const [id, levels] of [[model, flashLevels], [flash, flashLevels], [qwen, qwenLevels]] as const) {
      expect(models.find((m: { id: string }) => m.id === id).reasoningEfforts).toEqual(levels)
      expect(config[id].capabilities.reasoning).toEqual({ supported: true, effort: Object.values(levels) })
    }
    expect(models.find((m: { id: string }) => m.id === other)).not.toHaveProperty('reasoningEfforts')
    expect(config[other].capabilities).not.toHaveProperty('reasoning')
  }
  try {
    await bridge.connect({ source: 'omp' })
    check()
    bridge.close()
    await bridge.restore()
    check()
    expect(request).toHaveBeenCalledOnce()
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

test('직접 저장은 DSH의 지정한 ref만 바꾸며 재시작과 연결 해제에 키체인이 필요 없다', async () => {
  const {bridge,dir,vault}=fixture()
  const home = join(dir,'.dsh'), path = join(home,'.credentials.yaml')
  mkdirSync(home,{mode:0o700})
  writeFileSync(path,'version: 1\nrefs:\n  DEEPSEEK_API_KEY: dummy_other_token # keep\n',{mode:0o600})
  try {
    await bridge.connect(secret)
    expect(JSON.parse(readFileSync(join(dir,'coral-key.json'),'utf8'))).toEqual({source:'dsh',models:[model]})
    expect((statSync(path).mode & 0o777)).toBe(0o600)
    expect(readFileSync(path,'utf8')).toContain('dummy_other_token # keep')
    expect(readFileSync(path,'utf8')).toContain(coralRef)
    expect(await dshCoral(home).read()).toBe(secret)
    bridge.close()
    await bridge.restore()
    expect(bridge.state().connected).toBe(true)
    expect(JSON.stringify(bridge.state())).not.toContain(secret)
    await bridge.connect(null)
    expect(await dshCoral(home).read()).toBe(secret)
    expect((await bridge.connect({source:'dsh'})).connected).toBe(true)
    for (const spy of Object.values(vault)) expect(spy).not.toHaveBeenCalled()
  } finally { bridge.close() }
})
test('이전 구독 키는 수동 이동 시에만 열고 검증이 실패하면 암호문을 남긴다', async () => {
  const {bridge,dir,vault,request}=fixture()
  const file = join(dir,'coral-key.json')
  const before = JSON.stringify({encrypted: Buffer.from(JSON.stringify({secret,models:[model]})).toString('base64')})
  writeFileSync(file,before)
  try {
    await bridge.restore()
    expect(bridge.state()).toMatchObject({legacy:true,connected:false})
    expect(vault.decrypt).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(new Response(null,{status:401}))
    await expect(bridge.connect({source:'legacy'})).rejects.toThrow('401')
    expect(readFileSync(file,'utf8')).toBe(before)
    expect(await dshCoral(join(dir,'.dsh')).read()).toBeUndefined()
    expect(await bridge.connect({source:'legacy'})).toMatchObject({legacy:false,connected:true})
    expect(JSON.parse(readFileSync(file,'utf8')).source).toBe('dsh')
    expect(await dshCoral(join(dir,'.dsh')).read()).toBe(secret)
  } finally { bridge.close() }
})
test('DSH 파일 오류와 공개 권한에서 원문 노출이나 덮어쓰기를 막는다', async () => {
  const {dir}=fixture()
  const home=join(dir,'.dsh'), path=join(home,'.credentials.yaml')
  mkdirSync(home,{mode:0o700})
  const broken = 'version: 1\nrefs: [dummy_secret_invalid_yaml'
  writeFileSync(path,broken,{mode:0o600})
  const native=dshCoral(home)
  await expect(native.write(secret)).rejects.toThrow(/^DeepSeek Harness의 .credentials.yaml 형식과 소유자 전용 권한을 확인하세요.$/)
  expect(readFileSync(path,'utf8')).toBe(broken)
  chmodSync(path,0o644)
  await expect(native.write(secret)).rejects.toThrow('소유자')
  expect(readFileSync(path,'utf8')).toBe(broken)
})
test('DSH에 이미 다른 구독 키가 있으면 동의 없이 바꾸지 않는다', async () => {
  const {bridge,dir,request}=fixture()
  const native = dshCoral(join(dir,'.dsh'))
  await native.write('existing_example_token')
  try {
    const refuse = vi.fn(async () => false)
    expect((await bridge.connect(secret,refuse)).connected).toBe(false)
    expect(refuse).toHaveBeenCalledOnce()
    expect(request).not.toHaveBeenCalled()
    expect(await native.read()).toBe('existing_example_token')
    await bridge.connect(secret,async()=>true)
    expect(await native.read()).toBe(secret)
  } finally { bridge.close() }
})
