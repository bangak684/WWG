#!/usr/bin/env node
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const mode = process.env.USER || ''
const threadId = '890b2f07-131e-4bc1-ac89-94a63e381f4d'
const turnId = 'turn-1'
const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const notify = (method, params = {}) => out({ method, params: { threadId, turnId, ...params } })
const item = { type: 'imageGeneration', id: 'img', status: 'completed', result: png }
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (process.env.CODEX_HOME && mode.startsWith('wwg-test-')) {
    appendFileSync(join(process.env.CODEX_HOME, 'methods'), JSON.stringify({ method, params }) + '\n')
  }
  const ok = (result) => out({ id, result })
  switch (method) {
    case 'initialize':
      if (mode === 'wwg-test-init-fail') { out({ id, error: { code:503, message:'HTTP 503 temporary, api_key=secret-test' } }); break }
      if (mode === 'wwg-test-init-null') { ok(null); break }
      if (mode === 'wwg-test-init-noise') {
        out(null)
        out({ id:2, result:{ rateLimits:{ planType:'wrong' } } })
        ok({})
      }
      ok({})
      break
    case 'account/rateLimits/read':
      if (mode === 'wwg-test-rate-fail') { out({ id, error: { code:503, message:'Login service unavailable, api_key=secret-test' } }); break }
      if (mode === 'wwg-test-rate-big') { process.stdout.write('x'.repeat(2_100_000)); process.stdin.pause(); break }
      ok({ rateLimits: { planType: 'fixture', primary: { usedPercent: 20 } } })
      break
    case 'account/read':
      if (mode === 'wwg-test-account-offline') { out({ id, error: { code:503, message:'login service unavailable, api_key=secret-test' } }); break }
      if (mode === 'wwg-test-account-expired') { out({ id, error: { code:401, message:'secret-test' } }); break }
      if (mode === 'wwg-test-account-missing') { ok({ account:null }); break }
      if (mode === 'wwg-test-account-malformed') { ok({ account:{} }); break }
      ok({ account: { type: mode === 'wwg-test-key' || process.env.OPENAI_API_KEY ? 'apiKey' : 'chatgpt' } })
      break
    case 'modelProvider/capabilities/read': ok({ imageGeneration: mode !== 'wwg-test-disabled' }); break
    case 'config/read': ok({ config: { model_provider: 'openai', mcp_servers: { project: {} }, plugins: { p: {} } } }); break
    case 'thread/start':
      ok({ thread: { id: threadId, ephemeral: true }, modelProvider: mode === 'wwg-test-provider' ? 'custom' : 'openai',
        sandbox: { type: 'readOnly', networkAccess: false } })
      break
    case 'turn/start':
      if (mode === 'wwg-test-early-start') {
        notify('turn/started', { turnId:'other', turn:{ id:'other' } })
        notify('item/completed', { turnId:'other', item:{ ...item, status:'failed' } })
      }
      if (mode === 'wwg-test-early-valid') {
        notify('item/started', { item:{ ...item, status:'inProgress' } })
        notify('item/completed', { item })
        notify('turn/completed', { turn:{ id:turnId, items:[] } })
        ok({ turn:{ id:turnId } })
        process.stdin.destroy()
        break
      }
      if (mode === 'wwg-test-early-item') notify('item/completed', { turnId:'unknown', item:{ ...item, status:'failed' } })
      ok({ turn: { id: turnId } })
      if (mode === 'wwg-test-duplicate-turn') ok({ turn:{ id:'other' } })
      if (mode === 'wwg-test-no-turn') notify('item/completed', { turnId:undefined, item:{ ...item, status:'failed' } })
      if (mode === 'wwg-test-early-error') {
        out({ id, error:{ code:401, message:'irrelevant' } })
      }
      notify('item/completed', { threadId: 'other', item: { ...item, status: 'failed' } })
      notify('item/completed', { turnId: 'other', item: { ...item, status: 'failed' } })
      notify('item/started', { item: { ...item, status: 'inProgress', result: '' } })
      if (mode === 'wwg-test-hang' || params.input[0].text.endsWith('test-cancel')) break
      if (mode === 'wwg-test-limit') notify('item/completed', { item: { ...item, status: 'failed', failure: { type: 'usageLimitExceeded' } } })
      if (mode !== 'wwg-test-empty' && mode !== 'wwg-test-end') notify('item/completed', { item })
      if (mode === 'wwg-test-usage') await new Promise(resolve => setTimeout(resolve, 80))
      notify('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 120, outputTokens: 15, totalTokens: 135, cachedInputTokens: 50, reasoningOutputTokens: 4 }, last: { totalTokens: 82 }, modelContextWindow: 400000 } })
      notify('turn/completed', { turn: { id: turnId, items: mode === 'wwg-test-end' ? [item] : [] } })
      break
    case 'turn/interrupt': process.exit(0)
  }
}
