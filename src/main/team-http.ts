import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/server'
import { WWG_VERSION } from '../shared/version'
import { handleMcp } from './mcp-http'
import { TEAM_SERVER, TEAM_TOOL } from './team-call'
import { offerTeam, TEAM_DESCRIPTION, teamProposal, type ProposeTeam } from './team-tool'

// ACP가 HTTP MCP를 지원할 때만 실행한다. 한 CLI 실행이 다른 대화에 배정할 수 없다.
// 임의 경로와 차례별 번호를 모두 확인하고, 파일·명령·기록을 여는 도구는 제공하지 않는다.
export async function startTeamHttp(propose: ProposeTeam) {
  const name = TEAM_SERVER + '_' + randomBytes(6).toString('hex')
  const path = '/mcp/' + randomBytes(32).toString('hex')
  let host = ''
  let closed = false
  const makeServer = () => {
    const api = new McpServer({ name, version:WWG_VERSION })
    api.registerTool(TEAM_TOOL, { description:TEAM_DESCRIPTION, inputSchema:teamProposal },
      async (input: unknown) => offerTeam(request => {
        if (closed) throw new Error('종료된 연결입니다.')
        propose(request)
      },input))
    return api
  }
  const http = createServer({ requestTimeout:15_000, headersTimeout:10_000 }, (req,res) => {
    if (closed || req.headers.origin !== undefined || req.headers.host !== host || req.url !== path) {
      res.writeHead(403).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405,{ Allow:'POST' }).end()
      return
    }
    void handleMcp(req,res,makeServer,128 * 1024).catch(() => res.destroy())
  })
  http.maxConnections = 8
  await new Promise<void>((resolve,reject) => {
    http.once('error', reject)
    http.listen(0,'127.0.0.1',() => { http.off('error',reject); resolve() })
  })
  const close = () => {
    if (closed) return
    closed = true
    http.close()
    http.closeAllConnections()
  }
  http.on('error',close)
  http.unref()
  const address = http.address()
  if (!address || typeof address === 'string') {
    close()
    throw new Error('협업 도구를 준비할 수 없습니다.')
  }
  host = '127.0.0.1:' + address.port
  return { config:{ type:'http' as const, name, url:'http://' + host + path, headers:[] }, close }
}
