import { expect, test, vi } from 'vitest'
import { AcpPermissions } from './acp-modes'
import { autoGate } from './approval'

const options = (currentValue: string, ids = ['workspace-write', 'agent', 'agent-full-access']) => ({
  configOptions: [
    {id:'collaboration_mode', type:'select', currentValue:'plan', options:[{value:'plan'}]},
    {id:'mode', type:'select', currentValue, options:ids.map(value => ({value}))},
  ],
})

test('Codex 관리 설정에서 제공하지 않는 모드는 요청하지 않으며 협업 모드와 혼동하지 않는다',async()=>{
  const modes = new AcpPermissions('codex')
  modes.read(options('workspace-write',['read-only','workspace-write']))
  expect(modes.current).toBe('default')
  expect(modes.choices).toEqual(['readOnly','default'])
  expect(modes.plan).toBe(false)
  const request = vi.fn()
  await expect(modes.set('fullAccess',request)).rejects.toThrow()
  await expect(modes.set('allowAll',request)).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})

test('Codex가 요청과 다른 권한을 반환하거나 결과를 생략하면 적용되었다고 알리지 않는다',async()=>{
  const modes = new AcpPermissions('codex')
  modes.read(options('agent'))
  for(const response of [options('agent'),{}]) {
    await expect(modes.set('fullAccess',async()=>response)).rejects.toThrow('확인하지 않았습니다')
    expect(modes.current).toBe('autoApprove')
  }
  expect(modes.gate).toBeUndefined()
})

test('구형 Codex는 session/set_mode로 실제 광고한 권한만 선택한다',async()=>{
  const modes = new AcpPermissions('codex')
  modes.read({modes:{currentModeId:'workspace-write',availableModes:[{id:'workspace-write'},{id:'agent-full-access'}]}})
  const request = vi.fn(async()=>({}))
  await modes.set('fullAccess',request)
  expect(request).toHaveBeenCalledWith('session/set_mode',{modeId:'agent-full-access'})
  expect(modes.current).toBe('fullAccess')
  modes.changed('workspace-write')
  expect(modes.current).toBe('default')
})

test('일반 ACP의 위험한 요청은 자동 승인에서 묻고 모두 승인에서만 허용하며 수동 선택이 프리셋보다 우선한다',async()=>{
  const modes = new AcpPermissions('antigravity',autoGate)
  const prompt = {cwd:'/tmp/wwg',signal:new AbortController().signal,call:{kind:'execute',rawInput:{command:'git push origin main'}}}
  expect(modes.current).toBe('autoApprove')
  expect((await modes.gate!(prompt)).decision).toBe('ask')
  const request = vi.fn()
  await modes.set('allowAll',request)
  expect((await modes.gate!(prompt)).decision).toBe('allow')
  await modes.set('default',request)
  expect(modes.gate).toBeUndefined()
  expect(request).not.toHaveBeenCalled()
})
