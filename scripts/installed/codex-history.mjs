// 별도 HOME과 루프백 공급자에서 생성한 시험 기록만 다룬다.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { zstdCompressSync } from 'node:zlib'

// 단순히 환경 변수만 확인하지 않고 실제 Codex 앱 서버가 두 홈에서 찾는 대화 목록을 비교한다.
async function listThreads(env, cwd) {
  const proc = spawn(env.CODEX_PATH, ['app-server'], { env, cwd, stdio: ['pipe','pipe','ignore'], timeout: 15000 })
  proc.stdin.on('error', () => {})
  const send = message => proc.stdin.write(JSON.stringify(message) + '\n')
  const output = createInterface({ input: proc.stdout })
  try {
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'wwg_test', version: '1' } } })
    for await (const line of output) {
      const response = JSON.parse(line)
      if (response.error) throw new Error(response.error.message)
      if (response.id === 1) {
        send({ method: 'initialized' })
        send({ id: 2, method: 'thread/list', params: { sourceKinds: [], modelProviders: [] } })
      }
      if (response.id === 2) return response.result.data.map(thread => thread.id)
    }
    throw new Error('Codex 대화 목록 조회가 종료되었습니다.')
  } finally {
    output.close()
    proc.stdin.end()
    proc.kill()
  }
}

export async function verifyCodexHistory({ root, dir, kit, env, manager, index, view, adapter, wait }) {
  const id = view.sessionId
  const row = index.list('codex', dir).find(s => s.sessionId === id)
  assert(row?.codexLocal)
  await manager.closeAll()
  const profiles = join(root, 'codex-home')
  const privateHome = join(profiles, readdirSync(profiles)[0])
  const relative = readdirSync(join(privateHome, 'sessions'), { recursive: true }).find(name => name.endsWith(id + '.jsonl'))
  assert(relative, 'WWG 전용 기록 누락')
  const contents = readFileSync(join(privateHome, 'sessions', relative))
  assert(!existsSync(join(env.CODEX_HOME, 'sessions')), '기본 Codex 홈에 WWG 대화가 기록됨')
  assert.deepEqual(await listThreads(env, dir), [])
  assert((await listThreads({ ...env, CODEX_HOME: privateHome, CODEX_SQLITE_HOME: privateHome }, dir)).includes(id))
  console.log('실제 Codex 앱 서버 대화 목록 · 기본 홈 0개, WWG에서 새 대화 확인')

  // 이전 WWG가 기본 홈에 남긴 대화를 모의한다. 새 전용 홈에는 이미 모델 조회를 거쳐 DB가 있다.
  for (const compressed of [false, true]) {
    const legacy = join(root, compressed ? 'legacy-zst' : 'legacy')
    const original = join(legacy, 'sessions', relative + (compressed ? '.zst' : ''))
    mkdirSync(dirname(original), { recursive: true })
    const before = compressed ? zstdCompressSync(contents) : contents
    writeFileSync(original, before)
    writeFileSync(join(legacy, 'config.toml'), readFileSync(join(env.CODEX_HOME, 'config.toml')))
    const old = kit.createSessionIndex(join(legacy, 'wwg', 'sessions.json'))
    old.touch({ ...row, codexLocal: undefined })
    const fresh = () => new kit.SessionManager({
      env: { ...env, CODEX_HOME: legacy, CODEX_SQLITE_HOME: legacy }, sdk: {},
      agents: { codex: kit.acpSdk({ id: 'codex', name: 'Codex', command: adapter, args: [] }, old) },
      readGit: async () => ({ isRepo: false, branch: null, changes: [] }), emit: () => {},
    })
    const marker = 'WWG-QA-SOLO WWG 전용 후속 질문'
    for (const restart of [false, true]) {
      const session = fresh()
      try {
        if (!restart) await session.cliModels('codex', true)
        await session.list(dir)
        const resumed = await session.open(dir, id)
        await session.models(resumed.key)
        await wait(resumed, () => resumed.health?.connection === 'connected')
        assert(resumed.entries.some(e => e.kind === 'user' && e.text.includes('짧게 답하세요.')))
        if (restart) {
          assert.equal(resumed.entries.filter(e => e.kind === 'user' && e.text === marker).length, 1)
        } else {
          const count = resumed.entries.length
          await session.send(resumed.key, marker)
          await wait(resumed, () => resumed.state === 'idle' && resumed.entries.slice(count).some(e => e.kind === 'assistant'))
        }
      } finally { await session.closeAll() }
      assert.deepEqual(readFileSync(original), before, '기존 앱의 원본 대화가 바뀌었습니다.')
      assert(!readdirSync(legacy).some(f => /^state_.*\.sqlite/.test(f)), '기본 홈의 색인에 접근했습니다.')
    }
    console.log('기존 대화 복원 · ' + (compressed ? '압축' : '일반') + ' 기록, 후속 전송, 재시작과 원본 보존 통과')
  }
}
