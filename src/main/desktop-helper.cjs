// ChatGPT / Codex의 표준 입출력과 WWG의 사용자 전용 Unix 소켓을 연결한다.
// 실행 요청을 자동 재전송하지 않는다. WWG가 다시 열리면 다음 요청부터 새 소켓에 접속한다.
'use strict'
const { createInterface } = require('node:readline')
const { request } = require('node:http')
const { join } = require('node:path')
const { readFileSync } = require('node:fs')
const clients = new Map()
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n')
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('close', () => { for (const req of clients.values()) req.destroy() })
lines.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (!msg || !msg.method) return
  if (msg.method === 'notifications/cancelled') {
    clients.get(msg.params?.requestId)?.destroy()
    return
  }
  if (msg.id === undefined) return
  const id = msg.id
  const reply = (part) => send({ jsonrpc: '2.0', id, ...part })
  if (Buffer.byteLength(line) > 12 * 1024 * 1024 || clients.size >= 24 || clients.has(id)) {
    return reply({ error: { code: -32600, message: '요청 크기나 동시 요청 수를 줄여 주세요.' } })
  }
  function finish(part) {
    if (!clients.delete(id)) return
    if (part) return reply(part)
    // 오프라인일 때도 도구 목록만 등록할 수 있다. 사용자가 보낸 본문이나 결과는 저장하지 않는다.
    try {
      const catalog = JSON.parse(readFileSync(join(__dirname, 'catalog.json'), 'utf8'))
      if (msg.method === 'initialize') return reply({ result: catalog.init })
      if (msg.method === 'tools/list') return reply({ result: catalog.tools })
    } catch {}
    reply({ error: { code: -32000, message: 'WWG 설정에서 ChatGPT 앱 연결을 켜 주세요. 실행 결과가 불확실하면 대화창의 작업 기록을 확인하세요.' } })
  }
  const req = request({
    socketPath: join(__dirname, 'wwg.sock'), method: 'POST', path: '/mcp', agent: false,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
  }, (res) => {
    let body = ''
    res.setEncoding('utf8')
    res.on('data', (s) => { body += s })
    res.on('error', () => finish())
    res.on('end', () => {
      try {
        const data = JSON.parse(body)
        if (data.id === id && (data.result || data.error)) return finish(data)
      } catch {}
      finish()
    })
  })
  clients.set(id, req)
  req.on('error', () => finish())
  req.setTimeout(90000, () => req.destroy())
  req.end(line)
})
