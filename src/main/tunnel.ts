import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { validOrganization, validRuntimeKey, validTunnelId } from '../shared/tunnel'

export type TunnelCredential = ({ apiKey: string } | { file: string }) & { organization?: string }

export function tunnelCommand(id: string, source: TunnelCredential, url: string) {
  if (!validTunnelId(id)) throw new Error('터널 ID를 확인하세요.')
  // 실행 인수와 부모 환경에 키 또는 로컬 MCP 수신 주소를 남기지 않는다.
  const env: NodeJS.ProcessEnv = {
    HOME: process.env.HOME, PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
    MCP_SERVER_URL: 'url=' + url,
  }
  if (source.organization) {
    if (!validOrganization(source.organization)) throw new Error('조직 ID를 확인하세요.')
    env.CONTROL_PLANE_ORGANIZATION_ID = source.organization
  }
  let ref: string
  if ('apiKey' in source) {
    if (!validRuntimeKey(source.apiKey)) throw new Error('런타임 API 키를 한 줄로 입력하세요.')
    env.WWG_TUNNEL_API_KEY = source.apiKey
    ref = 'env:WWG_TUNNEL_API_KEY'
  } else {
    ref = 'file:' + source.file
  }
  const args = ['run', '--control-plane.tunnel-id', id, '--control-plane.api-key', ref, '--health.listen-addr', '127.0.0.1:0']
  return { args, env }
}

export function startTunnel(id: string, source: TunnelCredential, url: string) {
  const bin = ['/opt/homebrew/bin/tunnel-client', '/usr/local/bin/tunnel-client'].find((p) => existsSync(p))
  if (!bin) throw new Error('tunnel-client를 찾지 못했습니다. 로컬 연결을 켜고 수신 주소를 직접 연결하세요.')
  const { args, env } = tunnelCommand(id, source, url)
  try {
    return spawn(bin, args, { stdio: 'ignore', env })
  } catch {
    throw new Error('터널을 시작하지 못했습니다. 설치 상태와 연결 설정을 확인하세요.')
  }
}
