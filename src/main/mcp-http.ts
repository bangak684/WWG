import type { IncomingMessage, ServerResponse } from 'node:http'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler, isLegacyRequest, WebStandardStreamableHTTPServerTransport, type McpServer } from '@modelcontextprotocol/server'

// 각 요청은 별도 서버로 처리한다. 호출자가 소켓, 접근 권한과 요청 크기를 정한다.
export async function handleMcp(req: IncomingMessage, res: ServerResponse, makeServer: () => McpServer, maxRequestBodySize: number) {
  const modern = createMcpHandler(makeServer, { legacy: 'reject', maxRequestBodySize })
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
