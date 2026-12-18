import { expect, test, vi } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { balances } from './balances'
import { codexLimits, deepseekBalance, goLimits } from '../shared/limits'
import { estimate } from '../shared/usage'

test('계정은 개별 동의 전에는 조회하지 않으며 오류에 키나 본문이 섞이지 않는다', async () => {
  const dir=mkdtempSync(join(tmpdir(),'wwg-account-'))
  const file=join(dir,'settings.json'), keys=join(dir,'refs')
  writeFileSync(keys,'refs:\n  WWG_OPENCODE_GO_API_KEY: exampleGO\n  DEEPSEEK_API_KEY: exampleDS\n')
  const request=vi.fn(async (_url: unknown,_options: unknown) => new Response('sensitive',{status:401}))
  const a=balances(file,keys,request)
  await Promise.all(a.sources.map(s=>s.read()))
  expect(request).not.toHaveBeenCalled()
  a.set('go',true)
  const result=await balances(file,keys,request).sources[1].read()
  expect(request).toHaveBeenCalledWith('https://opencode.ai/inference/go/v1/usage',expect.objectContaining({redirect:'error',headers:{Authorization:'Bearer exampleGO'}}))
  expect(JSON.stringify(result)).not.toMatch(/sensitive|example/)
  a.set('go',false)
  await a.sources[1].read()
  expect(request).toHaveBeenCalledTimes(1)
  expect(()=>a.set('codex',true)).toThrow()
})

test('잔여량, 화폐 잔액과 단가 기반 예상 금액을 분리한다',()=>{
  const raw={primary:{usedPercent:10,windowDurationMins:300}}
  expect(codexLimits({rateLimits:raw,rateLimitsByLimitId:{codex:raw,spark:raw}}).windows.map(w=>w.label)).toEqual(['5시간','spark · 5시간'])
  expect(goLimits({usage:{rolling:{percent:23},weekly:{status:'rate-limited',percent:99},monthly:{percent:0}}}).windows.map(w=>w.leftPercent)).toEqual([77,0,100])
  expect(deepseekBalance({balance_infos:[{currency:'CNY',total_balance:'0.00'},{currency:'USD',total_balance:'2.25'}]}).balances?.map(b=>b.amount)).toEqual(['0.00','2.25'])
  const u={inputTokens:1_000_000,outputTokens:50_000,costUsd:null}
  expect(estimate(u)).toBeNull()
  expect(estimate(u,{input:2,output:10})).toBe(2.5)
})
