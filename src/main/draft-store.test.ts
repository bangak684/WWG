import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, test, vi } from 'vitest'
import { DraftStore } from './draft-store'

const paths: string[] = []
afterEach(() => { for (const p of paths.splice(0)) rmSync(p, { force: true, recursive: true }) })
const fake = {
  available: async () => true,
  encrypt: async (s: string) => Buffer.from(Buffer.from(s).toString('base64')),
  decrypt: async (s: Buffer) => Buffer.from(s.toString(), 'base64').toString(),
}
const session = { kind: 'session', id: '../임시', agent: 'codex', title: '제목', at: 123, dir: '/test', session: null, text: '작성 중에 종료' }
function temp() {
  const root = mkdtempSync(join(tmpdir(), 'draft-'))
  paths.push(root)
  return root
}

test('초안은 마지막 글만 남고, 첨부와 파일명에 원문이 남지 않는다', async () => {
  const root = temp()
  const shelf = new DraftStore(root, fake)
  const saving = [shelf.write(session), shelf.write({ ...session, text: '마지막 글', files: ['secret.txt'] })]
  await shelf.drain()
  await Promise.all(saving)
  const files = readdirSync(root)
  expect(files).toHaveLength(1)
  expect(files[0]).toMatch(/^[0-9a-f]{64}\.draft$/)
  expect(readFileSync(join(root, files[0]), 'utf8')).not.toContain('마지막 글')
  const reload = new DraftStore(root, fake)
  expect(await reload.read()).toEqual({ items: [{ ...session, text: '마지막 글' }], failed: false })
  await reload.write({ ...session, text: '' })
  expect(readdirSync(root)).toHaveLength(0)
})

test('삭제와 저장이 겹쳐도 보낸 글을 복구하지 않고, 키체인 오류 시 기존 원본을 보존한다', async () => {
  const root = temp()
  const slow = vi.fn(async (s: string) => { await new Promise((r) => setTimeout(r, 8)); return fake.encrypt(s) })
  const shelf = new DraftStore(root, { ...fake, encrypt: slow })
  const first = shelf.write(session)
  await new Promise((r) => setTimeout(r, 2))
  await Promise.all([first, shelf.write({ ...session, text: '' })])
  expect(shelf.busy).toBe(false)
  expect(readdirSync(root)).toHaveLength(0)
  await shelf.write(session)
  const locked = new DraftStore(root, { ...fake, available: async () => false, decrypt: async () => { throw new Error() } })
  await expect(locked.write({ ...session, text: '잘못된 변경' })).rejects.toThrow('키체인')
  expect((await locked.read()).failed).toBe(true)
  expect((await shelf.read()).items[0]).toEqual(session)
})

test('실패한 초안만 종료 경고에 포함하고 재시도와 삭제가 성공하면 해제한다', async () => {
  let ready = false
  const shelf = new DraftStore(temp(), { ...fake, available: async () => ready })
  const other = { ...session, id: '다른 초안' }
  await Promise.allSettled([shelf.write(session), shelf.write(other)])
  expect(shelf.unsavedCount).toBe(2)
  await expect(shelf.write({ ...session, text: '수정' })).rejects.toThrow()
  expect(shelf.unsavedCount).toBe(2)
  await shelf.write({ ...other, text: '' })
  expect(shelf.unsavedCount).toBe(1)
  ready = true
  await shelf.write({ ...session, text: '최종' })
  await shelf.drain()
  expect(shelf.unsavedCount).toBe(0)
  expect((await shelf.read()).items[0].text).toBe('최종')
})
