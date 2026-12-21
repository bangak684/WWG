import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Desk } from './desk'
import { desktopServer, type Approve } from './desktop-tools'
import { handleMcp } from './mcp-http'

// 사용자 전용 Unix 소켓을 통해 받은 ChatGPT 데스크톱 요청만 처리한다.
export async function respond(desk: Desk, req: IncomingMessage, res: ServerResponse, signal: AbortSignal, approve: Approve) {
  const lost = new AbortController()
  res.once('close', () => lost.abort())
  const active = AbortSignal.any([signal, lost.signal])
  return handleMcp(req, res, () => desktopServer(desk, active, approve), 12 * 1024 * 1024)
}
