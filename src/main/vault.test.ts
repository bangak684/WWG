import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { createProviderStore } from './providers'
import { DraftStore } from './draft-store'
import { sharedVault } from './vault'

const dirs: string[] = []
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'wwg-vault-'))
  dirs.push(root)
  const storage = {
    available: vi.fn(async () => true),
    encrypt: vi.fn(async (text: string) => Buffer.from(text).reverse()),
    decrypt: vi.fn(async (data: Buffer) => Buffer.from(data).reverse().toString()),
  }
  const vault = sharedVault(storage)
  return {
    root, storage, vault, drafts: new DraftStore(join(root, 'drafts'), vault),
    provider: { file: join(root, 'providers.json'), secretsFile: join(root, 'keys.json') },
  }
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const row = { id: '1', kind: 'chat', text: '초안', at: 1, title: '작업', dir: '', agent: '@desktop', session: null }
test('중지한 제공자와 빈 초안만으로는 키체인을 열지 않는다', async () => {
  const { provider, vault, storage, drafts } = setup()
  const active = await createProviderStore({ ...provider, vault: storage })
  await active.save({ name: '이전 설정', kind: 'anthropic', secret: 'test-secret' })
  storage.available.mockClear()
  const paused = await createProviderStore({ ...provider, vault, paused: true })
  expect(paused.state().secretsAvailable).toBe(false)
  await drafts.read()
  expect(storage.available).not.toHaveBeenCalled()
  expect(storage.decrypt).not.toHaveBeenCalled()
  const restored = await createProviderStore({ ...provider, vault })
  expect(restored.state().providers[1].hasSecret).toBe(true)
})
test('동시 초안 저장에서 키체인 확인을 공유하고 각 초안을 독립적으로 읽는다', async () => {
  const { storage, drafts } = setup()
  await Promise.all([drafts.write(row), drafts.write({ ...row, id: '2' })])
  expect((await drafts.read()).items).toHaveLength(2)
  expect(storage.available).toHaveBeenCalledTimes(1)
  expect(storage.decrypt).toHaveBeenCalledTimes(2)
})
test('거부하면 자동 저장이 반복 요청하지 않고 사용자가 누른 재시도만 다시 묻는다', async () => {
  const { storage, drafts } = setup()
  storage.available.mockRejectedValueOnce(new Error('거부'))
  await expect(drafts.write(row)).rejects.toThrow()
  await expect(drafts.write({ ...row, text: '다음' })).rejects.toThrow()
  expect(storage.available).toHaveBeenCalledTimes(1)
  expect(storage.encrypt).not.toHaveBeenCalled()
  await drafts.write(row, true)
  expect(storage.available).toHaveBeenCalledTimes(2)
  expect(drafts.unsavedCount).toBe(0)
})
