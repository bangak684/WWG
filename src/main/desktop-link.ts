import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { delimiter, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { WWG_VERSION } from '../shared/version'
import type { DesktopStatus } from '../shared/desk'
import type { Desk } from './desk'
import { respond } from './dot-bridge'
import type { Approve } from './dot-tools'
import helper from './desktop-helper.cjs?raw'

const exec = promisify(execFile)
const NAME = 'wwg_desktop'
type Options = { dir: string; env: Record<string, string>; desk: Desk; notify: () => void; approve: Approve }
const safeWrite = (file: string, text: string) => {
  const tmp = file + '.' + randomUUID()
  writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' })
  renameSync(tmp, file)
}

// 도구 이름과 입력 양식만 오프라인용으로 보관한다.
function meta(socketPath: string, method: string, params: object = {}) {
  return new Promise<unknown>((resolve, reject) => {
    const req = request({ socketPath, method: 'POST', path: '/mcp', agent: false,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', (s) => { text += s })
      res.on('error', reject)
      res.on('end', () => {
        try {
          const r = JSON.parse(text)
          if (!r.result) throw new Error('MCP 설정을 읽지 못했습니다.')
          resolve(r.result)
        } catch (err) { reject(err) }
      })
    })
    req.on('error', reject)
    req.setTimeout(4000, () => req.destroy())
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))
  })
}

export class DesktopLink {
  private server?: Server
  private abort = new AbortController()
  private status: DesktopStatus = { installed: false, running: false, enabled: false, registered: false, lastContact: 0, lastPoll: 0, issue: '' }
  private busy = false
  private since = 0
  private approving = false
  constructor(private opts: Options) {}
  private file(name: string) { return join(this.opts.dir, name) }
  private binary(name: string) {
    const path = (this.opts.env.PATH ?? '').split(delimiter).filter(isAbsolute).map((dir) => join(dir, name)).find((p) => existsSync(p))
    if (!path) throw new Error(name + ' 실행 파일을 찾지 못했습니다.')
    return path
  }
  snapshot(): DesktopStatus {
    const t = this.opts.desk.lastDesktopPoll
    return { ...this.status, lastPoll: this.status.enabled && t >= this.since ? t : 0 }
  }
  async detect() {
    const paths = ['/Applications', join(this.opts.env.HOME ?? '', 'Applications')]
    this.status.installed = paths.some((p) => existsSync(join(p, 'ChatGPT.app/Contents/MacOS/ChatGPT')))
    this.status.running = await exec('/usr/bin/pgrep', ['-x', 'ChatGPT'], { timeout: 2000 }).then(() => true, () => false)
  }
  private async cli(args: string[]) {
    try {
      return (await exec(this.binary('codex'), ['mcp', ...args], { env: this.opts.env, timeout: 12000, cwd: this.opts.dir })).stdout
    } catch (e) {
      if (args[0] === 'get' && /No MCP server named 'wwg_desktop' found/.test(String((e as { stderr?: string }).stderr))) return ''
      throw new Error('Codex의 MCP 설정을 확인하세요. 다른 연결은 변경하지 않았습니다.')
    }
  }
  private async inspect() {
    this.status.registered = false
    const raw = await this.cli(['get', NAME, '--json'])
    if (!raw) return false
    const current = JSON.parse(raw)
    const t = current.transport
    if (t?.type !== 'stdio' || t.command !== this.binary('node') || t.args?.length !== 1 || t.args[0] !== this.file('wwg.cjs'))
      throw new Error('같은 이름으로 등록된 다른 서버가 있어 변경하지 않았습니다.')
    if (current.enabled === false) throw new Error('ChatGPT의 MCP 서버 설정에서 wwg_desktop을 사용하도록 켜세요.')
    this.status.registered = true
    return true
  }
  private ensureDir() {
    mkdirSync(this.opts.dir, { mode: 0o700, recursive: true })
    const dir = lstatSync(this.opts.dir)
    if (!dir.isDirectory() || dir.uid !== process.getuid?.()) throw new Error('사용자 전용 연결 폴더가 필요합니다.')
    chmodSync(this.opts.dir, 0o700)
  }
  private async listen() {
    if (this.server) return
    const socket = this.file('wwg.sock')
    if (Buffer.byteLength(socket) >= 104) throw new Error('연결 폴더 경로가 너무 깁니다.')
    const stale = lstatSync(socket, { throwIfNoEntry: false })
    if (stale) {
      if (!stale.isSocket() || stale.uid !== process.getuid?.()) throw new Error('연결 파일을 확인하세요.')
      unlinkSync(socket)
    }
    this.abort = new AbortController()
    const signal = this.abort.signal
    const approve: Approve = async (text) => {
      if (this.approving || signal.aborted) return false
      this.approving = true
      try { return await this.opts.approve(text) } finally { this.approving = false }
    }
    const server = createServer((req, res) => {
      if (signal.aborted || req.method !== 'POST' || req.url !== '/mcp' || req.headers.origin) { res.writeHead(404).end(); return }
      if (this.status.enabled) this.status.lastContact = Date.now()
      void respond(this.opts.desk, req, res, 'desktop', signal, approve)
    })
    server.maxConnections = 24
    server.requestTimeout = 35000
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socket, () => resolve())
    })
    chmodSync(socket, 0o600)
    const init = await meta(socket, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'WWG', version: WWG_VERSION }, capabilities: {} })
    const tools = await meta(socket, 'tools/list')
    safeWrite(this.file('catalog.json'), JSON.stringify({ init, tools }))
    safeWrite(this.file('wwg.cjs'), helper)
    this.since = Date.now()
    this.status.enabled = true
  }
  close() {
    this.abort.abort()
    this.server?.close()
    this.server?.closeAllConnections()
    this.server = undefined
    this.status.enabled = false
    this.status.lastContact = 0
    this.opts.notify()
  }
  async restore() {
    if (existsSync(this.file('enabled'))) await this.change('restore')
  }
  async change(operation: 'connect' | 'restore' | 'stop' | 'remove' | 'check') {
    if (this.busy) throw new Error('연결 설정을 처리하고 있습니다.')
    this.busy = true
    this.status.issue = ''
    const flag = this.file('enabled')
    try {
      this.ensureDir()
      if (operation === 'stop' || operation === 'remove') {
        this.close()
        if (existsSync(flag)) unlinkSync(flag)
        if (operation === 'remove' && await this.inspect()) {
          await this.cli(['remove', NAME])
          this.status.registered = false
        }
        return
      }
      await this.detect()
      const known = await this.inspect()
      if (operation === 'check') return
      if (!known && operation === 'restore') throw new Error('기존 MCP 등록을 찾지 못했습니다. 다시 연결해 주세요.')
      await this.listen()
      if (!known) {
        await this.cli(['add', NAME, '--', this.binary('node'), this.file('wwg.cjs')])
        if (!await this.inspect()) throw new Error('MCP 등록을 확인할 수 없습니다.')
      }
      safeWrite(flag, '1')
    } catch (e) {
      if (operation === 'connect' || operation === 'restore') this.close()
      this.status.issue = e instanceof Error ? e.message : '연결할 수 없습니다.'
    } finally {
      this.busy = false
      this.opts.notify()
    }
  }
}
