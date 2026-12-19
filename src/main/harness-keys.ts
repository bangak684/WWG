import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ProviderConfig } from '../shared/providers'

const unsafe = () => Error('하네스의 키 파일과 소유자 전용 권한을 확인하세요.')
function inspect(path: string, dir = false) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return false
  if (info.uid !== process.getuid?.() || (dir ? !info.isDirectory() || (info.mode & 0o022) :
    !info.isFile() || info.nlink !== 1 || info.size > 4 * 1024 * 1024 || (info.mode & 0o077))) throw unsafe()
  return true
}
function privateText(path: string) {
  if (!inspect(dirname(path), true) || !inspect(path)) return
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.uid !== process.getuid?.() || info.nlink !== 1 || info.mode & 0o077 || info.size > 4 * 1024 * 1024) throw unsafe()
    return readFileSync(fd, 'utf8')
  } finally { closeSync(fd) }
}

export function writePrivateJson(path: string, data: unknown) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  inspect(dirname(path), true)
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' })
    renameSync(tmp, path)
  } finally { if (lstatSync(tmp, {throwIfNoEntry:false})) unlinkSync(tmp) }
}

const secretField = { anthropic: 'ANTHROPIC_API_KEY', custom: 'ANTHROPIC_AUTH_TOKEN', bedrock: 'AWS_BEARER_TOKEN_BEDROCK' } as const
// Claude Code의 --settings 형식. 전역 로그인 설정과 프로젝트 설정에는 쓰지 않는다.
export function claudeProfiles(home: string) {
  const root = join(home, 'wwg-profiles')
  const path = (id: string) => join(root, id + '.json')
  function has(id: string) {
    return inspect(home, true) && inspect(root, true) && inspect(path(id))
  }
  function read(p: ProviderConfig): string | undefined {
    if (p.kind === 'login' || p.kind === 'vertex' || !has(p.id)) return
    try {
      const env = JSON.parse(privateText(path(p.id))!).env
      if (p.kind === 'custom' && env.ANTHROPIC_BASE_URL !== p.baseUrl) throw unsafe()
      const key = env[secretField[p.kind]]
      if (typeof key !== 'string' || !key || key.length > 8192 || /[\x00-\x1f\x7f]/.test(key)) throw unsafe()
      return key
    } catch { throw Error('Claude Code 연결 설정과 키를 확인하세요. 주소가 바뀌면 키를 다시 입력하세요.') }
  }
  return {
    has, read,
    write(p: ProviderConfig, env: Record<string,string>) {
      inspect(home, true)
      inspect(root, true)
      inspect(path(p.id))
      writePrivateJson(path(p.id), { env })
      if (!read(p)) throw unsafe()
    },
    remove(id: string) { if (has(id)) unlinkSync(path(id)) },
  }
}

export const coralRef = 'WWG_CORALBRICKS_API_KEY'
export function dshCoral(home: string) {
  const path = join(home, '.credentials.yaml')
  const problem = () => Error('DeepSeek Harness의 .credentials.yaml 형식과 소유자 전용 권한을 확인하세요.')
  async function read() {
    try {
      const source = privateText(path)
      if (!source) return
      const { parseCredentialsDocument } = await import('@deepseek-ai/dsh-credentials-local')
      return parseCredentialsDocument(source, path).refs.get(coralRef)
    } catch { throw problem() }
  }
  return {
    read,
    async write(key: string) {
      try {
        const [{ Context }, { credentialRef }, { LocalCredentialProvider }] = await Promise.all([
          import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-credentials'), import('@deepseek-ai/dsh-credentials-local'),
        ])
        inspect(home, true)
        inspect(path)
        // 하네스와 같은 쓰기 잠금 및 YAML 편집기를 사용한다. 다른 계정과 주석을 보존한다.
        const provider = new LocalCredentialProvider(new Context(), { path, watch:false })
        await provider.set(credentialRef(coralRef), key)
        if (await read() !== key) throw problem()
      } catch { throw problem() }
    },
  }
}
