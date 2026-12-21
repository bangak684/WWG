// npm run test:soak [-- 기간(분) 간격(초)]. 별도 데이터와 가짜 ACP를 써서 실제 CLI나 계정에 연결하지 않는다.
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'

const minutes = Number(process.argv[2] ?? 0)
const interval = Number(process.argv[3] ?? (minutes ? 30 : 0))
assert(Number.isFinite(minutes) && minutes >= 0 && minutes <= 1440)
assert(Number.isFinite(interval) && interval >= 0 && interval <= 600)
const pixel = { mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAAAA1BMVEVqWs7esilFAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVRIie3BgQAAAADDoPlT3+AEVQEA0DEJMAAByFz+gAAAAABJRU5ErkJggg==' }
mkdirSync('release', { recursive: true })
const root = mkdtempSync(resolve('release/qa-soak-'))
async function until(check, label) {
  const deadline = Date.now() + 12000
  while (!check()) {
    assert(Date.now() < deadline, label)
    await delay(10)
  }
}
const children = () => process.getActiveResourcesInfo().filter(r => r === 'ProcessWrap').length

async function main() {
  const fixture = join(root, 'fake-acp.mjs')
  copyFileSync(resolve('src/main/fixtures/fake-acp.mjs'), fixture)
  await build({ configFile: false, logLevel: 'warn', build: {
    ssr: 'scripts/soak-entry.ts', outDir: join(root, 'out'), minify: false,
  } })
  const { SessionManager, acpSdk, createSessionIndex, createUsageStore, rendererEvents, reducer, initialState } =
    await import(pathToFileURL(join(root, 'out', 'soak-entry.js')).href)
  const start = Date.now()
  const deadline = start + minutes * 60000
  let round = 0, turns = 0, restarts = 0, reconnects = 0, events = 0, maxLatency = 0
  let permissions = 0, images = 0, lastAt = start, maxGap = 0
  const agents = ['codex', 'deepseek', 'local-test', 'codex']
  const baseline = children()
  const log = (stage) => {
    global.gc?.()
    const { heapUsed, rss } = process.memoryUsage()
    console.log(JSON.stringify({ stage, elapsedSec: Math.round((Date.now() - start) / 1000), round, turns, restarts,
      reconnects, permissions, images, events, maxLatency, maxGap, children: children() - baseline, heapMiB: +(heapUsed / 1048576).toFixed(2), rssMiB: +(rss / 1048576).toFixed(2) }))
  }
  // 같은 세션의 장시간 유지와 세션 전체를 닫고 다시 여는 경로를 모두 검사한다.
  const running = () => minutes ? Date.now() < deadline : round < 36
  while (running()) {
    let state = initialState
    const bus = rendererEvents(e => { events++; state = reducer(state, { type: 'event', event: structuredClone(e) }) })
    const usageFile = join(root, 'usage.json')
    const usage = createUsageStore(usageFile)
    const index = createSessionIndex(join(root, 'sessions.json'))
    const adapters = Object.fromEntries([...new Set(agents)].map(id => [id, acpSdk({
      id, name: 'Local test', command: process.execPath, args: [fixture, '', 'soak', id],
    }, index)]))
    const manager = new SessionManager({ sdk: {}, agents: adapters, env: { HOME: root }, usage,
      emit: bus.send, readGit: async () => ({ isRepo: false, branch: null, changes: [] }) })
    try {
      const views = await Promise.all(agents.map(id => manager.open(root, null, id)))
      for (const view of views) state = reducer(state, { type: 'opened', view: structuredClone(view) })
      await Promise.all(views.map(v => manager.models(v.key)))
      assert.equal(new Set(views.map(v => v.sessionId)).size, views.length)
      const sums = views.map(v => (usage.of(v.sessionId)?.outputTokens ?? 0))
      const cycles = minutes ? 120 : 12
      for (let i = 0; i < cycles && running(); i++) {
        const at = Date.now()
        maxGap = Math.max(maxGap, at - lastAt)
        lastAt = at
        state = reducer(state, { type: 'select', key: views[round % views.length].key })
        if (i % 12 === 4) {
          const view = views[Math.floor(round / 12) % views.length]
          const id = view.sessionId
          const size = view.entries.length
          await manager.reconnect(view.key)
          assert.equal(view.sessionId, id)
          assert.equal(view.entries.length, size)
          assert.equal(view.health.connection, 'connected')
          reconnects++
        }
        if (i % 10 === 7) {
          const view = views[round % views.length]
          const id = view.sessionId
          await manager.send(view.key, '죽어')
          await until(() => view.state === 'error', '죽은 프로세스 감지 실패')
          assert.equal(view.sessionId, id)
          restarts++
        }
        await Promise.all(views.map(async (v, k) => {
          const request = k === 2 && i % 10 === 2
          const image = k === 1 && i % 10 === 5
          const prompt = 'soak-' + round + '-' + k + (request ? '-permit' : image ? '-image' : '')
          await manager.send(v.key, prompt, image ? [pixel] : [])
          if (image) images++
          await manager.send(v.key, prompt + '-queued')
          if (request) {
            await until(() => v.state === 'requires_action' && v.pending.length === 1, '승인 요청을 받지 못했습니다')
            manager.answer(v.key, v.pending[0].id, { kind: 'deny' })
            permissions++
          }
          await until(() => v.state === 'idle' && !v.outbox, '대기 메시지 처리 실패')
          const answers = v.entries.filter(e => e.kind === 'assistant').slice(-2)
          assert.deepEqual(answers.map(e => e.text), ['응답 ' + prompt + ' 👍', '응답 ' + prompt + '-queued 👍'])
          assert.equal(v.turnUsage?.outputTokens, 5)
          sums[k] += 10
          assert.equal(v.usage?.outputTokens, sums[k])
          turns += 2
        }))
        bus.flush()
        const persisted = createUsageStore(usageFile)
        for (const v of views) {
          const ui = state.views[v.key]
          assert.deepEqual(ui.entries, v.entries)
          assert.equal(ui.streamingText, '')
          assert.equal(ui.state, 'idle')
          assert.equal(ui.health.connection, 'connected')
          assert(ui.health.firstOutputAt >= ui.turnStartedAt)
          assert(ui.health.finishedAt >= ui.health.firstOutputAt)
          assert.equal(ui.turnLive.phase, 'done')
          assert.equal(ui.turnLive.outputTokens, 5)
          if (v.agent === 'deepseek') assert.equal(ui.health.peakRate, 10)
          assert.deepEqual(ui.summary, v.summary)
          assert.equal(ui.pending.length, 0)
          assert.equal(ui.outbox, undefined)
          assert.deepEqual(persisted.of(v.sessionId), v.usage)
        }
        maxLatency = Math.max(maxLatency, Date.now() - at)
        round++
        if (round === 1 || round % 10 === 0) log('running')
        if (minutes && interval && running()) await delay(Math.min(interval * 1000, deadline - Date.now()))
      }
    } finally {
      await manager.closeAll()
      bus.flush()
    }
    await until(() => children() <= baseline, '종료한 CLI가 남아 있습니다')
    log('closed')
  }
  assert(turns && turns === round * 8)
  log('passed')
}
try { await main() } finally { rmSync(root, { recursive: true, force: true }) }
