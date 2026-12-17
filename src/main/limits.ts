import { execFile, spawn } from 'node:child_process'
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { WWG_VERSION } from '../shared/version'
import { agyLimits, claudeLimits, codexLimits, museLimits, type CliLimits, type Parsed } from '../shared/limits'

export type LimitSource = { id: string; name: string; read: () => Promise<Parsed> }
const KEEP_MS = 60_000 // 설정 화면을 여닫을 때마다 CLI를 띄우지 않게 잠깐 기억한다
const TIMEOUT_MS = 20_000

// CLI마다 한도를 읽는다. 하나가 실패해도 나머지는 보인다
export function createLimits(deps: { sources: LimitSource[]; now?: () => number }): { read(force: boolean): Promise<CliLimits[]> } {
  let kept: { at: number; list: CliLimits[] } | null = null
  const now = deps.now ?? Date.now
  return {
    async read(force) {
      if (!force && kept && now() - kept.at < KEEP_MS) return kept.list
      const list = await Promise.all(
        deps.sources.map(async ({ id, name, read }): Promise<CliLimits> => {
          try {
            return { id, name, ...(await read()) }
          } catch (err) {
            const missing = (err as { code?: unknown } | null)?.code === 'ENOENT'
            return { id, name, plan: null, windows: [], note: missing ? '설치되어 있지 않습니다.' : `읽지 못했습니다: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}` }
          }
        }),
      )
      kept = { at: now(), list }
      return list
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
    execFile(command, args, { env, timeout: TIMEOUT_MS, maxBuffer: 1_000_000 }, (err, stdout) => {
      if (err && !stdout) return reject(err)
      try {
        resolve(JSON.parse(stdout))
      } catch {
        reject(new Error('알 수 없는 출력'))
      }
    })
  })

type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Record<string, unknown> }) => { close(): void; usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (opts?: { skipBehaviors?: boolean }) => Promise<unknown> }

// Claude Code: 글을 보내지 않는 실행을 잠깐 띄워 /usage 자료만 묻는다(모델 요청은 없다).
// shortcut: SDK가 실험 단계라고 밝힌 함수다, 이름이나 모양이 바뀌면 "읽지 못했습니다"로 보이고 여기를 고친다
async function claude(query: QueryFn, options: Record<string, unknown>): Promise<Parsed> {
  const never = (async function* (): AsyncGenerator<SDKUserMessage> {
    await new Promise(() => {})
  })()
  const run = query({ prompt: never, options: { ...options, persistSession: false } })
  try {
    if (!run.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET) throw new Error('이 버전의 Claude Code는 한도를 알려 주지 않습니다')
    return claudeLimits(await late(run.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })))
  } finally {
    run.close()
  }
}

// Codex: app-server에 JSON-RPC로 한 번 묻고 끈다
function codex(env: Record<string, string>): Promise<Parsed> {
  const proc = spawn('codex', ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'] })
  proc.stdin.on('error', () => {}) // 명령이 없거나 먼저 끝났을 때의 쓰기 오류. 까닭은 아래 error·exit가 알린다
  const send = (msg: unknown) => proc.stdin.write(JSON.stringify(msg) + '\n')
  return late(
    new Promise<Parsed>((resolve, reject) => {
      let buf = ''
      proc.on('error', reject)
      proc.on('exit', () => reject(new Error('응답 없이 끝났습니다')))
      proc.stdout.on('data', (chunk) => {
        buf += chunk
        for (let i = buf.indexOf('\n'); i !== -1; i = buf.indexOf('\n')) {
          let msg: { id?: unknown; result?: unknown; error?: { message?: unknown } }
          try {
            msg = JSON.parse(buf.slice(0, i))
          } catch {
            msg = {}
          }
          buf = buf.slice(i + 1)
          if (msg.id === 1) {
            send({ method: 'initialized' })
            send({ id: 2, method: 'account/rateLimits/read', params: null })
          } else if (msg.id === 2) {
            if (msg.error) reject(new Error(typeof msg.error.message === 'string' ? msg.error.message : '오류'))
            else resolve(codexLimits(msg.result))
          }
        }
      })
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'wwg', version: WWG_VERSION } } })
    }),
  ).finally(() => proc.kill())
}

export function cliSources(deps: { query: QueryFn; env: Record<string, string>; cwd: string; claudePath?: string }): LimitSource[] {
  const { env } = deps
  return [
    { id: 'claude', name: 'Claude Code', read: () => claude(deps.query, { cwd: deps.cwd, env, ...(deps.claudePath ? { pathToClaudeCodeExecutable: deps.claudePath } : {}) }) },
    { id: 'codex', name: 'Codex', read: () => codex(env) },
    { id: 'antigravity', name: 'Antigravity', read: async () => agyLimits(await json('agy', ['usage', '--json'], env)) },
    { id: 'muse', name: 'Muse Code', read: async () => museLimits(await json('muse', ['usage', '--json'], env)) },
  ]
}
