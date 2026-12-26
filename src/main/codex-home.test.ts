import { afterEach, expect, test } from 'vitest'
import { appendFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isCodexCli } from '../shared/agents'
import { codexHome, importCodexSession } from './codex-home'

const roots: string[] = []
const id = '01941f29-7c00-7001-8123-0123456789ab' // 2025-01-01 UTC
const row = { agent: 'codex', dir: '/project', title: '이전 대화', sessionId: id, lastModified: 1 }
const file = 'rollout-2025-01-01T09-00-00-' + id + '.jsonl'
const where = join('sessions', '2025/01/01', file)
function write(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
function setup() {
  const base = mkdtempSync(join(tmpdir(), 'wwg-codex-test-'))
  roots.push(base)
  const original = join(base, '.codex')
  const dir = join(base, 'Application Support', 'WWG')
  const env = { HOME: base, PATH: '/bin', CODEX_SQLITE_HOME: original, CODEX_THREAD_ID: 'outer', CODEX_SESSION_ID: 'parent',
    CODEX_TOOL_CALL_ID: 'call', CODEX_CONFIG: JSON.stringify({ sqlite_home: original, model_auto_compact_token_limit: 400000 }) }
  write(join(original, 'auth.json'), 'login-test')
  write(join(original, 'config.toml'), 'model = "gpt-test"\n')
  return { dir, original, env }
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

test('기본 Codex, 별도 설치, npx 어댑터를 인식하고 다른 CLI는 건드리지 않는다', () => {
  expect(isCodexCli({ id:'codex', command:'npx', args:[] })).toBe(true)
  expect(isCodexCli({ id:'custom', command:'/usr/local/bin/codex-acp', args:[] })).toBe(true)
  expect(isCodexCli({ command:'/usr/local/bin/npx', args:['-y','@agentclientprotocol/codex-acp@2.15.0'] })).toBe(true)
  expect(isCodexCli({ command:'npx', args:['@zed-industries/codex-acp'] })).toBe(true)
  expect(isCodexCli({ command:'npx', args:['@other/codex-acp'] })).toBe(false)
  expect(isCodexCli({ command:'dsh', args:['acp','codex-acp'] })).toBe(false)
})

test('로그인과 설정은 파일 복사 없이 참조하고 대화, 색인, 부모 스레드는 격리한다', () => {
  const { dir, original, env } = setup()
  write(join(original, 'history.jsonl'), 'other')
  write(join(original, 'state_5.sqlite'), 'db')
  write(join(original, 'skills/test/SKILL.md'), 'skill')
  write(join(original, where), 'unrelated')
  const before = { ...env }
  const { home, env: child } = codexHome(dir, env)
  expect(child).toMatchObject({ HOME: env.HOME, PATH: '/bin', CODEX_HOME: home, CODEX_SQLITE_HOME: home })
  expect(child).not.toHaveProperty('CODEX_THREAD_ID')
  expect(child).not.toHaveProperty('CODEX_SESSION_ID')
  expect(child).not.toHaveProperty('CODEX_TOOL_CALL_ID')
  expect(JSON.parse(child.CODEX_CONFIG!)).toEqual({ sqlite_home: home, model_auto_compact_token_limit: 400000 })
  expect(env).toEqual(before)
  expect(JSON.stringify(child)).not.toContain('login-test')
  expect(lstatSync(home).mode & 0o777).toBe(0o700)
  for (const name of ['auth.json', 'config.toml', 'skills']) expect(readlinkSync(join(home, name))).toBe(join(original, name))
  for (const name of ['state_5.sqlite', 'history.jsonl', 'session_index.jsonl', where]) expect(existsSync(join(home, name))).toBe(false)
  expect(readdirSync(join(home, 'sessions'))).toEqual([])
  expect(codexHome(dir, env).home).toBe(home)
  const other = codexHome(dir, { ...env, CODEX_HOME: join(env.HOME, 'alternate') })
  expect(other.home).not.toBe(home)
  expect(existsSync(join(other.home, 'auth.json'))).toBe(false)
})

test.each(['sessions', 'state_5.sqlite', 'history.jsonl', 'session_index.jsonl', 'config.toml'])('전용 홈을 기본 저장소로 돌리는 링크는 실행 전에 거절한다 · %s', name => {
  const { dir, original, env } = setup()
  const { home } = codexHome(dir, env)
  const path = join(home, name)
  rmSync(path, { recursive: true, force: true })
  symlinkSync(join(original, 'sessions'), path)
  expect(() => codexHome(dir, env)).toThrow('전용 Codex 기록')
})

test('명시적으로 공유되는 DB와 잘못된 홈에 기본 기록을 쓰지 않는다', () => {
  const { dir, original, env } = setup()
  write(join(original, 'config.toml'), 'sqlite_home = "/somewhere"\n')
  expect(() => codexHome(dir, env)).toThrow('sqlite_home')
  expect(() => codexHome(dir, { ...env, CODEX_HOME: 'relative' })).toThrow('전용 Codex 기록')
  expect(() => codexHome(dir, { ...env, CODEX_HOME: join(dir, 'codex-home') })).toThrow('전용 Codex 기록')
})

test.each(['plain', 'compressed', 'archived'])('선택한 과거 대화 한 건만 가져오고 이후 원본과 독립적으로 이어 쓴다 · %s', async kind => {
  const { dir, original, env } = setup()
  const profile = codexHome(dir, env)
  const ext = kind === 'compressed' ? '.zst' : ''
  const from = join(original, kind === 'archived' ? join('archived_sessions', file) : where + ext)
  const to = join(profile.home, where + ext)
  write(from, 'old')
  write(join(original, where.replace(id, id.slice(0, -1) + '3')), 'unrelated')
  await importCodexSession(profile, { ...row, codexLocal: true })
  expect(existsSync(to)).toBe(false)
  await importCodexSession(profile, row)
  expect(lstatSync(to).ino).not.toBe(lstatSync(from).ino)
  expect(lstatSync(to).mode & 0o777).toBe(0o600)
  expect(readdirSync(dirname(to))).toEqual([file + ext])
  appendFileSync(to, '-wwg')
  await importCodexSession(profile, row)
  expect(readFileSync(to, 'utf8')).toBe('old-wwg')
  expect(readFileSync(from, 'utf8')).toBe('old')
})

test('가짜 세션 ID나 다른 파일에 연결된 기록을 이전하지 않는다', async () => {
  const { dir, original, env } = setup()
  const profile = codexHome(dir, env)
  const source = join(original, where)
  mkdirSync(dirname(source), { recursive: true })
  symlinkSync(join(original, 'auth.json'), source)
  await importCodexSession(profile, { ...row, sessionId: '../auth.json' })
  await expect(importCodexSession(profile, row)).rejects.toThrow('전용 Codex 기록')
  rmSync(source)
  linkSync(join(original, 'auth.json'), source)
  await expect(importCodexSession(profile, row)).rejects.toThrow('전용 Codex 기록')
  expect(readdirSync(join(profile.home, 'sessions'))).toEqual([])
})
