import { execFile, spawn } from 'node:child_process'
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { cliErrorCause } from '../shared/diagnostics'
import { WWG_VERSION } from '../shared/version'
import { agyLimits, claudeLimits, codexLimits, museLimits, type CliLimits, type Parsed } from '../shared/limits'
import { codexHome } from './codex-home'
import { createQueue } from './queue'
import { pathDirs } from './cli-paths'
import { CLAUDE_MISSING, codexExecutable, executablePath } from './paths'

export type LimitSource = { id: string; name: string; read: () => Promise<Parsed> }
const KEEP_MS = 60_000 // 설정 화면을 여닫을 때마다 CLI를 띄우지 않게 잠깐 기억한다
const TIMEOUT_MS = 20_000

// 오류 원문에는 CLI가 출력한 헤더, 키와 계정 이름이 섞일 수 있다.
class LimitError extends Error {}
function failure(error: unknown) {
  if (error instanceof LimitError) return error
  if (error instanceof Error && error.message === CLAUDE_MISSING) return new LimitError(CLAUDE_MISSING)
  switch (cliErrorCause(error)) {
    case 'missing': return new LimitError('설치되어 있지 않습니다.')
    case 'auth': return new LimitError('읽지 못했습니다: 로그인이 필요합니다')
    case 'timeout': return new LimitError('한도 조회 시간이 초과되었습니다.')
    case 'network': return new LimitError('네트워크나 서비스에 연결하지 못했습니다.')
    case 'access': return new LimitError('한도를 조회할 권한이 없습니다.')
    case 'quota': return new LimitError('요청 한도에 도달했습니다. 잠시 후 다시 시도하세요.')
    default: return new LimitError('한도 응답을 확인할 수 없습니다.')
  }
}

// CLI마다 한도를 읽는다. 하나가 실패해도 나머지는 보인다.
export function createLimits(deps: { sources: LimitSource[]; now?: () => number; locked?: (id: string) => boolean }) {
  let kept: { at: number; list: CliLimits[] } | undefined
  let pending: Promise<CliLimits[]> | undefined
  const active = new Map<string, number>()
  const now = deps.now ?? Date.now
  async function fetchOne({ id, name, read }: LimitSource): Promise<CliLimits> {
    active.set(id, (active.get(id) ?? 0) + 1)
    try {
      return { id, name, ...(await read()) }
    } catch (err) {
      return { id, name, plan: null, windows: [], note: failure(err).message }
    } finally {
      const count = (active.get(id) ?? 1) - 1
      if (count) active.set(id, count)
      else active.delete(id)
    }
  }
  return {
    busy: (id: string) => active.has(id),
    invalidate() { pending = undefined; kept = undefined },
    read(force: boolean): Promise<CliLimits[]> {
      if (!force && pending) return pending
      if (!force && kept) {
        const age = now() - kept.at
        if (age >= 0 && age < KEEP_MS) return Promise.resolve(kept.list)
      }
      let skipped = false
      const request = Promise.all(deps.sources.map((source): CliLimits | Promise<CliLimits> => {
        if (!deps.locked?.(source.id)) return fetchOne(source)
        skipped = true
        return { id:source.id, name:source.name, plan:null, windows:[], note:'CLI 관리 작업이 끝난 뒤 새로고침하세요.' }
      }))
      pending = request
      request.then(list => {
        if (pending !== request) return
        kept = skipped ? undefined : { at: now(), list }
        pending = undefined
      }, () => { if (pending === request) pending = undefined })
      return request
    },
  }
}

export const late = <T>(work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('시간 초과')), TIMEOUT_MS)))]).finally(() => clearTimeout(timer))
}

// 셸을 거치지 않고 정해진 명령만 돌려 JSON 한 덩이를 받는다
const json = (command: string, args: string[], env: Record<string, string>): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const file = executablePath(command, pathDirs(env.PATH))
    if (!file) return reject(Object.assign(new Error('실행 파일을 찾지 못했습니다.'), { code:'ENOENT' }))
    const child = execFile(file, args, { env, timeout: TIMEOUT_MS, killSignal:'SIGKILL', maxBuffer: 1_000_000 }, (err, stdout) => {
      if (err) return reject(failure(err))
      try {
        resolve(JSON.parse(stdout))
      } catch {
        reject(new Error('알 수 없는 출력'))
      }
    })
    child.stdin?.end()
  })

type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Record<string, unknown> }) => { close(): void; usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (opts?: { skipBehaviors?: boolean }) => Promise<unknown> }

// Claude Code: 글을 보내지 않는 실행을 잠깐 띄워 /usage 자료만 묻는다(모델 요청은 없다).
// shortcut: SDK가 실험 단계라고 밝힌 함수다, 이름이나 모양이 바뀌면 "읽지 못했습니다"로 보이고 여기를 고친다
async function claude(query: QueryFn, options: Record<string, unknown>): Promise<Parsed> {
  const input = createQueue<SDKUserMessage>()
  let run: ReturnType<QueryFn> | undefined
  try {
    run = query({ prompt: input.iterable, options: { ...options, persistSession: false } })
    if (!run.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET) throw new LimitError('이 버전의 Claude Code는 한도를 알려 주지 않습니다')
    return claudeLimits(await late(run.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })))
  } finally {
    input.end()
    run?.close()
  }
}

// Codex: app-server에 JSON-RPC로 한 번 묻고 끈다
async function codex(shell: Record<string, string>, dataDir: string): Promise<Parsed> {
  const file = codexExecutable(shell)
  const { env } = codexHome(dataDir, shell)
  const proc = spawn(file, ['app-server'], { env, cwd:dataDir, stdio: ['pipe', 'pipe', 'ignore'] })
  proc.stdin.on('error', () => {}) // 명령이 없거나 먼저 끝났을 때의 쓰기 오류. 까닭은 아래 error·exit가 알린다
  const send = (msg: unknown) => proc.stdin.write(JSON.stringify(msg) + '\n')
  let phase = 1
  try {
    return await late(new Promise<Parsed>((resolve, reject) => {
      let buffer = ''
      const fail = (err: unknown) => { phase = 0; reject(failure(err)) }
      const accept = (line: string) => {
        let msg: { id?: unknown; result?: unknown; error?: unknown; method?: unknown } | null
        try { msg = JSON.parse(line) } catch { return }
        if (!phase || msg?.id !== phase || msg.method != null) return
        if (msg.error != null || !msg.result || typeof msg.result !== 'object' || Array.isArray(msg.result)) return fail(msg.error)
        if (phase === 1) {
          phase = 2
          send({ method: 'initialized' })
          send({ id: 2, method: 'account/rateLimits/read', params: null })
        } else {
          phase = 0
          resolve(codexLimits(msg.result))
        }
      }
      proc.on('error', fail)
      proc.stdout.on('error', fail)
      proc.once('close', () => {
        if (phase && buffer) accept(buffer)
        if (phase) fail(new LimitError('한도 응답을 받기 전에 CLI가 종료되었습니다.'))
      })
      proc.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        if (!phase) return
        buffer += chunk
        for (let i = buffer.indexOf('\n'); phase && i >= 0; i = buffer.indexOf('\n')) {
          if (i > 1_000_000) return fail(new LimitError('한도 응답이 너무 큽니다.'))
          accept(buffer.slice(0, i))
          buffer = buffer.slice(i + 1)
        }
        if (phase && buffer.length > 1_000_000) fail(new LimitError('한도 응답이 너무 큽니다.'))
      })
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'wwg', version: WWG_VERSION } } })
    }))
  } finally {
    phase = 0
    proc.stdin.end()
    if (proc.pid && proc.exitCode === null && !proc.signalCode) {
      proc.kill()
      const force = setTimeout(() => proc.kill('SIGKILL'), 2000)
      force.unref()
      proc.once('close', () => clearTimeout(force))
    }
  }
}

export function cliSources(deps: { query: QueryFn; env: Record<string, string>; cwd: string }): LimitSource[] {
  const { env } = deps
  return [
    { id: 'claude', name: 'Claude Code', read: () => claude(deps.query, { cwd: deps.cwd, env }) },
    { id: 'codex', name: 'Codex', read: () => codex(env, deps.cwd) },
    { id: 'antigravity', name: 'Antigravity', read: async () => agyLimits(await json('agy', ['usage', '--json'], env)) },
    { id: 'muse', name: 'Muse Code', read: async () => museLimits(await json('muse', ['usage', '--json'], env)) },
  ]
}
