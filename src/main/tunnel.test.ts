import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TunnelKey } from './tunnel-key'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import type { BrowserWindow } from 'electron'
import { afterEach, expect, test, vi } from 'vitest'
import type { Desk } from './desk'
import type { DesktopLink } from './desktop-link'
import { ImageUploads } from './image-uploads'
import { registerDesk } from './desk-ipc'
import { DotBridge } from './dot-bridge'
import { startTunnel, tunnelCommand } from './tunnel'
import { validRuntimeKey, validTunnelId } from '../shared/tunnel'

const pick = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ dialog: { showOpenDialog: pick } }))
vi.mock('./tunnel', async (original) => ({ ...await original<typeof import('./tunnel')>(), startTunnel: vi.fn() }))

const id = 'tunnel_' + 'a1'.repeat(16)
const secret = 'only-a-test-value'
const url = 'http://127.0.0.1:4567/mcp/local-only'
const active: DotBridge[] = []
afterEach(() => {
  for (const b of active.splice(0)) b.stop()
  vi.resetAllMocks()
})

function setup(keys?: TunnelKey) {
  const desk = { jobs: [], active: 0, roles: [], wake: vi.fn() } as unknown as Desk
  const bridge = new DotBridge(desk, vi.fn())
  active.push(bridge)
  const child = Object.assign(new EventEmitter(), { kill: vi.fn() })
  vi.mocked(startTunnel).mockReturnValue(child as unknown as ChildProcess)
  let invoke!: (input: unknown) => unknown
  registerDesk((name, fn) => { if (name === 'wwg:desk') invoke = fn }, desk, bridge,
    { snapshot: () => ({}) } as DesktopLink, () => ({} as BrowserWindow), keys)
  return { invoke, bridge, child }
}

test('직접 입력한 키와 MCP 주소를 자식 환경으로만 넘기고 키 파일 방식도 유지한다', () => {
  const original = process.env.WWG_TUNNEL_API_KEY
  const { args, env } = tunnelCommand(id, { apiKey: secret }, url)
  expect(args).toContain('env:WWG_TUNNEL_API_KEY')
  expect(args.join(' ')).not.toContain(secret)
  expect(args.join(' ')).not.toContain(url)
  expect(env.WWG_TUNNEL_API_KEY).toBe(secret)
  expect(env.MCP_SERVER_URL).toBe('url=' + url)
  expect(env.OPENAI_API_KEY).toBeUndefined()
  expect(process.env.WWG_TUNNEL_API_KEY).toBe(original)
  const file = tunnelCommand(id, { file: '/tmp/key file' }, url)
  expect(file.args).toContain('file:/tmp/key file')
  expect(file.env.WWG_TUNNEL_API_KEY).toBeUndefined()
})

test('터널 ID와 키를 확인하고 잘못된 입력은 파일 선택이나 터널 시작으로 넘어가지 않는다', async () => {
  const { invoke, bridge } = setup()
  expect(validTunnelId(id)).toBe(true)
  expect(validTunnelId(id.slice(0, -1))).toBe(false)
  for (const apiKey of ['', ' ', 'a\nb', 'a\u0000b', 'a\u200bb', 'x'.repeat(8193)]) {
    expect(validRuntimeKey(apiKey)).toBe(false)
    await expect(invoke({ type: 'tunnel', id, apiKey })).rejects.toThrow('잘못된 요청')
  }
  await expect(invoke({ type: 'tunnel', id: 'wrong', apiKey: secret })).rejects.toThrow('터널 ID')
  await expect(invoke({ type: 'tunnel', id, file: '/tmp/key' })).rejects.toThrow('잘못된 요청')
  expect(pick).not.toHaveBeenCalled()
  expect(startTunnel).not.toHaveBeenCalled()
  expect(bridge.snapshot().url).toBe('')
})

test('직접 입력하면 파일 창 없이 한 번만 실행하고 상태와 실패 안내에 키를 남기지 않는다', async () => {
  const { invoke, bridge, child } = setup()
  const input = { type: 'tunnel', id, apiKey: '  ' + secret + '\n' }
  const result = await invoke(input)
  expect(pick).not.toHaveBeenCalled()
  expect(startTunnel).toHaveBeenCalledWith(id, { apiKey: secret }, bridge.snapshot().url)
  expect(JSON.stringify(result)).not.toContain(secret)
  child.emit('spawn')
  expect(bridge.snapshot().tunnel).toBe('running')
  await expect(invoke(input)).rejects.toThrow('이미')
  expect(startTunnel).toHaveBeenCalledTimes(1)
  child.emit('error', new Error(secret))
  expect(bridge.snapshot().tunnel).toBe('failed')
  expect(JSON.stringify(bridge.snapshot())).not.toContain(secret)
  await invoke(input)
  bridge.stop()
  expect(child.kill).toHaveBeenCalledTimes(1)
  child.emit('exit', 0)
  expect(bridge.snapshot().tunnel).toBe('off')
})

test('키 파일 선택을 취소하면 연결을 켜지 않고, 시작 실패 시 기존 연결만 유지한다', async () => {
  const { invoke, bridge } = setup()
  const input = { type: 'tunnel', id }
  pick.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  await invoke(input)
  expect(startTunnel).not.toHaveBeenCalled()
  expect(bridge.snapshot().url).toBe('')
  pick.mockResolvedValue({ canceled: false, filePaths: ['/tmp/key'] })
  vi.mocked(startTunnel).mockImplementation(() => { throw new Error('연결 실패') })
  await expect(invoke(input)).rejects.toThrow('연결 실패')
  expect(startTunnel).toHaveBeenCalledWith(id, { file: '/tmp/key' }, expect.stringMatching(/^http:\/\/127\.0\.0\.1:/))
  expect(bridge.snapshot().url).toBe('')
  await bridge.enable()
  const before = bridge.snapshot().url
  await expect(invoke(input)).rejects.toThrow('연결 실패')
  expect(bridge.snapshot().url).toBe(before)
})

function storage() {
  const dir = mkdtempSync(join(tmpdir(), 'wwg-key-'))
  const path = join(dir, 'tunnel-key.json')
  const vault = {
    available: vi.fn(async () => true),
    encrypt: vi.fn(async (s: string) => Buffer.from(s).reverse()),
    decrypt: vi.fn(async (b: Buffer) => Buffer.from(b).reverse().toString()),
  }
  return { vault, path, load: () => new TunnelKey(path, vault), clean: () => rmSync(dir, { recursive: true, force: true }) }
}

test('재시작 후 저장된 터널만 재사용하고 키 원문 없이 저장 정보를 삭제한다', async () => {
  const { path, load, vault, clean } = storage()
  try {
    const first = setup(load())
    const saved = await first.invoke({ type: 'tunnel', id, apiKey: secret, remember: true })
    expect(saved).toMatchObject({ bridge: { savedTunnel: id } })
    expect(JSON.stringify(saved)).not.toContain(secret)
    expect(readFileSync(path, 'utf8')).not.toContain(secret)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    first.bridge.stop()
    const second = setup(load())
    expect(vault.decrypt).not.toHaveBeenCalled()
    await expect(second.invoke({ type: 'tunnelSaved', id: 'tunnel_' + 'b'.repeat(32) })).rejects.toThrow('저장된 키')
    expect(vault.decrypt).not.toHaveBeenCalled()
    const result = await second.invoke({ type: 'tunnelSaved', id })
    expect(startTunnel).toHaveBeenLastCalledWith(id, { apiKey: secret }, second.bridge.snapshot().url)
    expect(JSON.stringify(result)).not.toContain(secret)
    await second.invoke({ type: 'tunnelForget', id })
    expect(second.child.kill).not.toHaveBeenCalled()
    expect(existsSync(path)).toBe(false)
    expect(load().id).toBeUndefined()
    await expect(second.invoke({ type: 'tunnelSaved', id })).rejects.toThrow('저장된')
  } finally { clean() }
})

test('키체인 오류, 일회용 입력 및 시작 실패에서 키를 기록하거나 기존 저장 정보를 덮어쓰지 않는다', async () => {
  const { path, load, vault, clean } = storage()
  try {
    const { invoke, bridge } = setup(load())
    const input = { type: 'tunnel', id, apiKey: secret, remember: true }
    vault.available.mockResolvedValueOnce(false)
    await expect(invoke(input)).rejects.toThrow('키체인')
    vault.encrypt.mockRejectedValueOnce(new Error(secret))
    await expect(invoke(input)).rejects.toThrow('키체인')
    expect(startTunnel).not.toHaveBeenCalled()
    await invoke({ ...input, remember: false })
    bridge.stop()
    expect(existsSync(path)).toBe(false)
    await invoke(input)
    bridge.stop()
    vi.mocked(startTunnel).mockImplementationOnce(() => { throw new Error('연결 실패') })
    await expect(invoke({ ...input, apiKey: 'replacement' })).rejects.toThrow('연결 실패')
    expect(await load().read(id)).toBe(secret)
    const other = 'tunnel_' + 'b'.repeat(32)
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), id: other }))
    await expect(load().read(other)).rejects.toThrow('저장된 키')
    vault.decrypt.mockRejectedValueOnce(new Error(secret))
    await expect(invoke({ type: 'tunnelSaved', id })).rejects.toThrow('키체인')
  } finally { clean() }
})

test('기존 저장 키에 조직 ID를 추가해 재사용하며 비워 연결하면 조직 정보만 지운다', async () => {
  const { path, load, clean, vault } = storage()
  const organization = 'org-testA0B'
  try {
    const encrypted = (await vault.encrypt(JSON.stringify({ id, apiKey: secret }))).toString('base64')
    writeFileSync(path, JSON.stringify({ id, encrypted }), { mode: 0o600 })
    const first = setup(load())
    for (const bad of ['sk-test', 'org-with space', 'org-test\nextra', 'proj_test']) {
      await expect(first.invoke({ type: 'tunnelSaved', id, organization: bad })).rejects.toThrow('잘못된 요청')
    }
    expect(startTunnel).not.toHaveBeenCalled()
    const result = await first.invoke({ type: 'tunnelSaved', id, organization })
    expect(result).toMatchObject({ bridge: { savedOrganization: organization, savedTunnel: id } })
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(startTunnel).toHaveBeenLastCalledWith(id, { apiKey: secret, organization }, first.bridge.snapshot().url)
    first.bridge.stop()
    const after = load()
    expect(after.organization).toBe(organization)
    expect(await after.read(id)).toBe(secret)
    const second = setup(after)
    await second.invoke({ type: 'tunnelSaved', id, organization: '' })
    expect(load().organization).toBeUndefined()
    expect(await load().read(id)).toBe(secret)
    const command = tunnelCommand(id, { apiKey: secret, organization }, url)
    expect(command.env.CONTROL_PLANE_ORGANIZATION_ID).toBe(organization)
    expect(command.args.join(' ')).not.toContain(organization)
    expect(tunnelCommand(id, { apiKey: secret }, url).env.CONTROL_PLANE_ORGANIZATION_ID).toBeUndefined()
    expect(tunnelCommand(id, { file: '/tmp/example', organization }, url).env.CONTROL_PLANE_ORGANIZATION_ID).toBe(organization)
  } finally { clean() }
})

test('Dot과 ChatGPT 앱의 전송 번호를 첨부 원본으로 한 번만 바꾸고 일반 파일 순서를 지킨다', async () => {
  const uploads = new ImageUploads()
  const chat = vi.fn()
  const desk = { jobs: [], active: 0, roles: [], chat } as unknown as Desk
  const bridge = { snapshot: () => ({ url }) } as unknown as DotBridge
  const desktop = { snapshot: () => ({ enabled: true }) } as unknown as DesktopLink
  let invoke!: (input: unknown) => unknown
  registerDesk((name, fn) => { if (name === 'wwg:desk') invoke = fn }, desk, bridge, desktop, () => null, undefined, uploads)
  for (const agent of ['@dot', '@desktop']) {
    const bytes = Buffer.alloc(8 * 1024 ** 2 + 1)
    Buffer.from('89504e470d0a1a0a00000000', 'hex').copy(bytes)
    const token = uploads.stage(bytes)
    const body = { type: 'chat', agent, text: '첨부', files: [], uploads: [{ name: 'a.txt', bytes: new Uint8Array([1]) }, { name: 'b.png', token }] }
    await invoke(body)
    const files = chat.mock.calls.at(-1)![4]
    expect(files.map((f: { name: string }) => f.name)).toEqual(['a.txt', 'b.png'])
    expect(files[1].bytes.equals(bytes)).toBe(true)
    await expect(invoke(body)).rejects.toThrow('다시')
  }
  expect(chat).toHaveBeenCalledTimes(2)
})
