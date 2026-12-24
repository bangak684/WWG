import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { writePrivateJson, dshCoral } from './harness-keys'
import type { Vault } from './providers'
import type { AgentDef } from './agents'

const base = 'https://inference.coralbricks.ai/v1'
const route = 'wwg-coralbricks'
const label = 'CoralBricks'
const credential = 'WWG_CORAL_LOCAL'
const flashEfforts = ['none', 'low', 'high', 'max']
const catalog: [id: string, name: string, efforts?: string[]][] = [
  ['deepseek-v4.1-flash-value', 'DeepSeek V4.1 Flash', flashEfforts],
  ['amazon-ergo-1.0-value', 'Amazon Ergo 1.0'],
  ['qwen4-35b-a3b-value', 'Qwen4 35B A3B'],
  ['deepseek-v4.1-flash-abliterated-value', 'DeepSeek V4.1 Flash Abliterated', flashEfforts],
  ['qwen4-35b-a3b-abliterated-value', 'Qwen4 35B A3B Abliterated', ['none', 'high', 'max']],
]
export const subscriptionModels = new Map(catalog.map(([id, name]) => [id, name]))
const modelEfforts = new Map(catalog.map(([id, , efforts]) => [id, efforts]))

// CoralBricks의 값은 두 CLI에서 공유한다. DSH는 none을 off로 표시한다.
function dshReasoning(id: string) {
  const efforts = modelEfforts.get(id)
  if (!efforts) return
  return Object.fromEntries(efforts.map(value => [value === 'none' ? 'off' : value, value]))
}

export type CoralLaunch = (def: AgentDef, env: NodeJS.ProcessEnv) => { args: string[]; env: NodeJS.ProcessEnv }

export function ompCoralKey(): Promise<string> {
  const bin = ['/opt/homebrew/bin/omp','/usr/local/bin/omp'].find(existsSync)
  if (!bin) throw Error('Homebrew에 설치된 OMP를 찾지 못했습니다.')
  return new Promise((resolve,reject) => {
    execFile(bin, ['token','coralbricks-subscription'], { cwd: '/', timeout: 10_000, maxBuffer: 8192 }, (err,out) => {
      if (err || !/^[a-zA-Z0-9_.-]{12,512}$/.test(out.trim())) return reject(Error('OMP에서 CoralBricks 구독 키를 읽지 못했습니다.'))
      resolve(out.trim())
    })
  })
}

const isKey = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_.-]{12,512}$/.test(s)

export function coralBridge(dir: string, vault: Vault, dshHome: string, request = fetch, fromOmp = ompCoralKey) {
  const dsh = dshCoral(dshHome)
  const file = join(dir, 'coral-key.json')
  const patch = join(dir, 'coral-acp.patch.yml')
  let omp = false
  let legacy = false
  let ompKey = ''
  let token = ''
  let ids: string[] = []
  let url = ''
  let tail = Promise.resolve()
  let queued = 0
  let error = ''
  let active: AbortController | undefined
  const state = () => ({ connected: !!token, omp, legacy, saved: existsSync(file), models: ids.map(id => subscriptionModels.get(id)!), error })
  // The private key never enters a model's environment, project settings or subprocess arguments.
  async function forward(req: IncomingMessage, res: ServerResponse, ticket: string) {
    if (res.destroyed || !token || ticket !== token) { res.writeHead(403).end(); return }
    const controller = new AbortController()
    active = controller
    const cancel = () => controller.abort()
    res.once('close', cancel)
    try {
      const parts: Buffer[] = []
      let length = 0
      for await (const chunk of req) {
        length += chunk.length
        if (length > 160 * 1024 * 1024) { res.writeHead(413).end(); return }
        parts.push(chunk)
      }
      const body = Buffer.concat(parts)
      const model = JSON.parse(body.toString())?.model
      if (!ids.includes(model) || ticket !== token) { res.writeHead(403).end(); return }
      const key = omp ? ompKey : await dsh.read()
      if (!isKey(key) || ticket !== token) throw Error('구독 키를 확인하세요.')
      const r = await request(base + '/chat/completions', {
        method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body, redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]),
      })
      if (!r.ok || !r.body) {
        await r.body?.cancel()
        res.writeHead(r.status || 502, { 'Content-Type':'application/json' }).end(JSON.stringify({ error: { message: 'CoralBricks HTTP ' + r.status + ' · 구독 키와 모델을 확인하세요.' } }))
        return
      }
      res.writeHead(200, { 'Content-Type': r.headers.get('content-type')?.startsWith('text/event-stream') ? 'text/event-stream' : 'application/json' })
      await pipeline(Readable.fromWeb(r.body as never), res)
    } catch {
      if (!res.headersSent) res.writeHead(502).end()
      else res.destroy()
    } finally { active = undefined; res.off('close',cancel) }
  }
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.origin || !token || req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end()
      return
    }
    if (queued >= 12) { res.writeHead(429).end(); return }
    queued++
    const ticket = token
    tail = tail.then(() => forward(req, res, ticket)).catch(() => res.destroy()).then(() => { queued-- })
  })
  async function activate(secret: string, models: string[], source: 'dsh' | 'omp', save: boolean, storeKey = false) {
    if (!server.listening) await new Promise<void>((resolve, reject) => {
      const fail = () => reject(Error('CoralBricks 로컬 연결을 열지 못했습니다.'))
      server.once('error', fail)
      server.listen(0, '127.0.0.1', () => { server.off('error', fail); resolve() })
    })
    const addr = server.address()
    if (!addr || typeof addr === 'string' || !models.length) throw Error('연결을 준비할 수 없습니다.')
    const baseURL = 'http://127.0.0.1:' + addr.port + '/v1'
    const list = models.map(id => ({ id, name: subscriptionModels.get(id), contextWindow: 1048576,
      maxTokens: 131072,
      reasoningEfforts: dshReasoning(id),
      input: id.startsWith('amazon') ? ['text'] : ['text','image'] }))
    writePrivateJson(patch, [{ id: 'llm-pi-ai', config: { providers: { [route]: {
      displayName: label, api: 'openai-completions', apiKeyEnv: credential, baseURL, models: list,
    } } } }])
    if (storeKey) await dsh.write(secret)
    if (save) writePrivateJson(file, { source, models })
    active?.abort()
    legacy = false
    omp = source === 'omp'
    ompKey = omp ? secret : ''
    ids = models
    token = randomBytes(32).toString('hex')
    url = baseURL
    error = ''
  }
  function close() {
    active?.abort()
    omp = false
    legacy = false
    ompKey = token = url = error = ''
    ids = []
    server.closeAllConnections()
    if (server.listening) server.close()
  }
  const launch: CoralLaunch = (def, env) => {
    const args = def.args
    const same = (id:string, name:string) => def.id === id && def.command === name && args.length === 1 && args[0] === 'acp'
    if (!token) return { args, env }
    if (same('deepseek','dsh')) return { args: [...args, '--patch', patch], env: { ...env, [credential]: token } }
    if (!same('opencode','opencode')) return { args, env }
    let config
    try { config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}') }
    catch { throw Error('OpenCode의 기존 인라인 설정을 읽을 수 없습니다.') }
    const models = Object.fromEntries(ids.map(id => {
      const effort = modelEfforts.get(id)
      return [id, {
        name: label + ' · ' + subscriptionModels.get(id), modelID: id,
        limit: { context: 1048576, output: 131072 },
        capabilities: {
          tools: true, input: id.startsWith('amazon') ? ['text'] : ['text','image'], output: ['text'],
          ...(effort && { reasoning: { supported: true, effort } }),
        },
      }]
    }))
    config.providers = { ...config.providers, [route]: { env: [credential], name: label, package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: url }, models } }
    return { args, env: { ...env, [credential]: token, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) } }
  }
  return {
    state, launch, close,
    async restore() {
      if (!existsSync(file)) return
      try {
        const { encrypted, source, models } = JSON.parse(readFileSync(file, 'utf8'))
        if (typeof encrypted === 'string') {
          legacy = true
          return
        }
        if (source !== 'omp' && source !== 'dsh' || !Array.isArray(models)) throw Error()
        omp = source === 'omp'
        const secret = omp ? await fromOmp() : await dsh.read()
        if (!isKey(secret)) throw Error()
        await activate(secret, [...subscriptionModels.keys()].filter(id => models.includes(id)), source, false)
      } catch { error = omp ? 'OMP의 CoralBricks 구독 키를 확인하고 다시 연결하세요.' : 'DeepSeek Harness의 구독 키를 확인하고 다시 연결하세요.' }
    },
    async connect(input: unknown, confirmReplace?: () => Promise<boolean>) {
      if (queued) throw Error('진행 중인 CoralBricks 요청이 끝나면 변경하세요.')
      if (input === null) {
        if (existsSync(file)) unlinkSync(file)
        close()
        return state()
      }
      const source = input && typeof input === 'object' && 'source' in input ? input.source : undefined
      const linked = source === 'omp'
      if (linked) input = await fromOmp()
      if (source === 'dsh') input = await dsh.read()
      if (source === 'legacy') {
        if (!legacy || !await vault.available(true)) throw Error('이전 키와 키체인 접근을 확인하세요.')
        try {
          const { encrypted } = JSON.parse(readFileSync(file, 'utf8'))
          input = JSON.parse(await vault.decrypt(Buffer.from(encrypted, 'base64'))).secret
        } catch { throw Error('이전 키를 열지 못했습니다. 기존 설정은 보존했습니다.') }
        const other = await dsh.read()
        if (other && other !== input) throw Error('DeepSeek Harness에 다른 구독 키가 있습니다. 기존 키를 보존했습니다.')
      }
      const secret = typeof input === 'string' ? input.trim() : ''
      if (!isKey(secret)) throw Error('구독 전용 키를 확인하세요.')
      if (!source) {
        const existing = await dsh.read()
        if (existing && existing !== secret && !await confirmReplace?.()) return state()
      }
      const response = await request(base + '/models', { headers: { Authorization: 'Bearer ' + secret }, redirect: 'error', signal: AbortSignal.timeout(12000) })
        .catch(() => { throw Error('CoralBricks에 연결하지 못했습니다. 네트워크를 확인하세요.') })
      if (!response.ok) throw Error('모델 조회 실패 (HTTP ' + response.status + '). 구독 키를 확인하세요.')
      const records = (await response.json().catch(() => null) as {data?:unknown} | null)?.data
      const models = [...subscriptionModels.keys()].filter(id => Array.isArray(records) && records.some(m => m?.id === id))
      if (!models.length) throw Error('이 키에 구독용 Value 모델이 없습니다.')
      await activate(secret, models, linked ? 'omp' : 'dsh', true, !linked && source !== 'dsh')
      return state()
    },
  }
}
