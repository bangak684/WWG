import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import type { ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { startTunnel, type TunnelCredential } from './tunnel'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler, isLegacyRequest, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import type { DeskSnapshot } from '../shared/desk'
import type { Desk, Sender } from './desk'
import { deskServer, type Endpoint, type Approve } from './dot-tools'

const off = (): DeskSnapshot['bridge'] => ({ url: '', agentUrl: '', tunnel: 'off', lastPoll: 0, issue: '' })
const token = () => '/mcp/' + randomBytes(32).toString('hex')
export type DotLink = { url: string; begin: (sessionId: string) => void; end: () => void; close: () => void }
export type DotLinkFactory = (agent: string, cwd: string) => Promise<DotLink>
export class DotBridge {
  private server?: Server
  private process?: ChildProcess
  private info = off()
  private since = 0
  private abort = new AbortController()
  constructor(private desk: Desk, private notify: () => void) {}
  snapshot() { return { ...this.info, lastPoll: this.server && this.desk.lastPoll >= this.since ? this.desk.lastPoll : 0 } }
  // ACP는 세션을 열 때만 도구를 등록한다. 호출 권한은 사용자가 선택한 한 차례에만 부여한다.
  async link(agent: string, cwd: string): Promise<DotLink> {
    const path = token()
    let url = ''
    let turn: { sender: Sender; abort: AbortController; connection: AbortSignal } | undefined
    const end = () => { turn?.abort.abort(); turn = undefined }
    const life = new AbortController()
    const server = createServer((req, res) => {
      if (life.signal.aborted || req.headers.origin || req.url !== path || 'http://' + req.headers.host + path !== url) {
        res.writeHead(404).end()
        return
      }
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return }
      const signal = turn ? AbortSignal.any([life.signal, turn.abort.signal, turn.connection]) : life.signal
      void respond(this.desk, req, res, 'agent', signal, undefined, turn?.sender ?? null)
    })
    server.maxConnections = 12
    server.requestTimeout = 35000
    const close = () => {
      if (life.signal.aborted) return
      life.abort()
      end()
      server.close()
      server.closeAllConnections()
    }
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => resolve())
      })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('위임 연결을 시작하지 못했습니다.')
      url = 'http://127.0.0.1:' + address.port + path
      return { url, end, close, begin: (sessionId) => {
        end()
        if (!sessionId || life.signal.aborted || !this.info.url) throw new Error('설정 → Dot 연결에서 수신 연결을 먼저 켜세요.')
        const owner = createHash('sha256').update(JSON.stringify([agent, cwd, sessionId])).digest('hex')
        turn = { sender: { owner, primary: agent }, abort: new AbortController(), connection: this.abort.signal }
      } }
    } catch (err) { close(); throw err }
  }
  async enable() {
    if (this.server) return
    const dot = token()
    const agent = token()
    this.abort = new AbortController()
    const signal = this.abort.signal
    const server = createServer((req, res) => {
      const host = req.headers.host
      const path = req.url
      if (signal.aborted || !host || 'http://' + host + dot !== this.info.url || req.headers.origin ||
          (path !== dot && path !== agent)) {
        res.writeHead(404).end()
        return
      }
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return }
      void respond(this.desk, req, res, path === dot ? 'dot' : 'agent', signal)
    })
    server.maxConnections = 24
    server.requestTimeout = 35000
    this.server = server
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => resolve())
      })
      const addr = server.address()
      if (!addr || typeof addr === 'string' || signal.aborted) throw new Error('로컬 연결 오류')
      const base = 'http://127.0.0.1:' + addr.port
      this.since = Date.now()
      this.info = { ...off(), url: base + dot, agentUrl: base + agent }
      this.notify()
    } catch (err) { this.stop(); throw err }
  }
  async connect(tunnel: string, credential: TunnelCredential) {
    if (this.process) throw new Error('이미 터널을 실행 중입니다.')
    const enableHere = !this.server
    if (enableHere) await this.enable()
    if (!this.info.url || this.process) throw new Error('연결 상태가 바뀌었습니다. 다시 시도하세요.')
    let child: ChildProcess
    try {
      child = startTunnel(tunnel, credential, this.info.url)
    } catch (error) {
      if (enableHere) this.stop()
      throw error
    }
    this.process = child
    this.info.tunnel = 'starting'
    this.info.issue = ''
    child.once('spawn', () => {
      if (this.process === child) { this.info.tunnel = 'running'; this.notify() }
    })
    const failed = () => {
      if (this.process !== child) return
      this.process = undefined
      this.info.tunnel = 'failed'
      this.info.issue = '터널 실행이 종료됐습니다. 터널 ID, 런타임 API 키와 Tunnels 읽기·사용 권한을 확인하세요.'
      this.notify()
    }
    child.once('error', failed)
    child.once('exit', failed)
    this.notify()
  }
  stop() {
    this.abort.abort()
    this.desk.wake()
    const child = this.process
    this.process = undefined
    child?.kill()
    this.server?.close()
    this.server?.closeAllConnections()
    this.server = undefined
    this.info = off()
    this.notify()
  }
}

export async function respond(desk: Desk, req: IncomingMessage, res: ServerResponse, role: Endpoint, signal: AbortSignal, approve?: Approve, sender?: Sender | null) {
  const lost = new AbortController()
  res.once('close', () => lost.abort())
  const active = AbortSignal.any([signal, lost.signal])
  const maxRequestBodySize = 12 * 1024 * 1024
  const makeServer = () => deskServer(desk, role, active, approve, sender)
  const modern = createMcpHandler(makeServer, { legacy: 'reject', responseMode: 'json', maxRequestBodySize })
  const handle = toNodeHandler({
    async fetch(request) {
      let parsedBody: unknown
      try { parsedBody = await request.json() }
      catch {
        return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 })
      }
      if (!await isLegacyRequest(request, parsedBody)) return modern.fetch(request, { parsedBody })
      // 기존 데스크톱 도우미는 SSE 대신 요청당 JSON 한 건을 읽는다.
      const api = makeServer()
      try {
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize,
        })
        await api.connect(transport)
        return await transport.handleRequest(request, { parsedBody })
      } finally { await api.close() }
    },
  }, { maxRequestBodySize })
  try { await handle(req, res) }
  catch { res.destroy() }
  finally { await modern.close() }
}
