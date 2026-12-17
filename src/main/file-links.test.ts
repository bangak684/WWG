import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { revealFileLink } from './file-links'

let base: string, dir: string
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'wwg-link-')))
  dir = join(base, 'project')
  await mkdir(dir)
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

test('프로젝트의 상대·절대·file URL과 줄 번호, 공백·한글을 실제 파일로 해석한다', async () => {
  const file = join(dir, '한 글.md')
  await writeFile(file, '링크')
  const show = vi.fn(), ask = vi.fn()
  for (const ref of ['한 글.md', './한%20글.md#L10', file, file + ':14:2', pathToFileURL(file).href, '한%20글.md?source=chat']) {
    expect(await revealFileLink(dir, ref, ask, show)).toBe('shown')
    expect(show).toHaveBeenLastCalledWith(file)
  }
  await writeFile(join(dir, 'README.md'), 'ok')
  expect(await revealFileLink(dir, 'README.md:12', ask, show)).toBe('shown')
  expect(show).toHaveBeenLastCalledWith(join(dir, 'README.md'))
  expect(ask).not.toHaveBeenCalled()
  await mkdir(join(dir, '신뢰하지 않는 앱.app'))
  expect(await revealFileLink(dir, '신뢰하지 않는 앱.app', ask, show)).toBe('shown')
  expect(show).toHaveBeenLastCalledWith(join(dir, '신뢰하지 않는 앱.app'))
})

test('다른 폴더와 외부로 이어지는 링크는 실제 경로를 확인한 뒤 Finder에서만 보여 준다', async () => {
  const file = join(base, '작업.command')
  await writeFile(file, 'data')
  await symlink(file, join(dir, 'inside.md'))
  for (const ref of [file, pathToFileURL(file).href, '../작업.command', 'inside.md']) {
    const ask = vi.fn(async () => false), show = vi.fn()
    expect(await revealFileLink(dir, ref, ask, show)).toBe('cancelled')
    expect(ask).toHaveBeenCalledWith(file)
    expect(show).not.toHaveBeenCalled()
    ask.mockResolvedValueOnce(true)
    expect(await revealFileLink(dir, ref, ask, show)).toBe('shown')
    expect(show).toHaveBeenCalledWith(file)
  }
})

test('잘못된 주소, 사라진 파일, 확인 중 바뀐 링크는 표시하지 않는다', async () => {
  const show = vi.fn(), ask = vi.fn()
  for (const ref of ['', 'file://otherhost/tmp', 'file:////server/path', 'file:///bad%zz', 'http://example.org', 'data:text/plain,x', 'javascript:bad', 'a%00.md', '%2Ffoo.txt', 'x%5Cfile', '//machine/home', 'x\nz', '#section', 'a'.repeat(4097)]) {
    expect(await revealFileLink(dir, ref, ask, show), ref.slice(0, 50)).toBe('invalid')
  }
  expect(await revealFileLink(dir, 'gone.txt', ask, show)).toBe('missing')
  expect(ask).not.toHaveBeenCalled()
  const outside = join(base, 'tmp.txt')
  await writeFile(outside, 'temp')
  expect(await revealFileLink(dir, outside, async () => {
    await rm(outside)
    await symlink(dir, outside)
    return true
  }, show)).toBe('missing')
  expect(show).not.toHaveBeenCalled()
})
