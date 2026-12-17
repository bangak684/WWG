import type { IncomingMessage, ServerResponse } from 'node:http'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler, isLegacyRequest, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import type { Desk } from './desk'
import { desktopServer, type Approve } from './desktop-tools'

// 사용자 전용 Unix 소켓을 통해 받은 ChatGPT 데스크톱 요청만 처리한다.
export async function respond(desk: Desk, req: IncomingMessage, res: ServerResponse, signal: AbortSignal, approve: Approve) {
  const lost = new AbortController()
  res.once('close', () => lost.abort())
  const active = AbortSignal.any([signal, lost.signal])
  const maxRequestBodySize = 12 * 1024 * 1024
  const makeServer = () => desktopServer(desk, active, approve)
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
