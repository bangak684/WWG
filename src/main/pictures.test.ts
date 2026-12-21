import { afterEach, expect, test, vi } from 'vitest'
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, truncateSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createPictureStore, readPicture } from './pictures'
import { PREVIEW_LIMIT } from '../shared/pictures'

const folders: string[] = []
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAAAA1BMVEVqWs7esilFAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVRIie3BgQAAAADDoPlT3+AEVQEA0DEJMAAByFz+gAAAAABJRU5ErkJggg==', 'base64')
const data = 'data:image/png;base64,' + png.toString('base64')
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wwg-media-')))
  folders.push(root)
  const dir = join(root, '작업')
  mkdirSync(dir)
  return dir
}
afterEach(() => { for (const dir of folders.splice(0)) rmSync(dir, { force: true, recursive: true }) })

test('공백이 있는 상대 경로·절대 경로·file URL과 실제 형식을 읽는다', async () => {
  const dir = setup()
  const path = join(dir, '새 사진.PNG')
  writeFileSync(path, png)
  for (const source of ['새 사진.PNG', path, pathToFileURL(path).href]) {
    expect(await readPicture(dir, source)).toEqual({ data })
  }
})

test('폴더를 벗어나는 경로·심볼릭 링크는 직접 확인한 파일만 읽는다', async () => {
  const dir = setup()
  const other = join(dir, '..', 'other.png')
  writeFileSync(other, png)
  symlinkSync(other, join(dir, 'link.png'))
  const confirm = vi.fn(async (_file: string) => false)
  for (const path of ['../other.png', 'link.png', pathToFileURL(other).href]) {
    expect(await readPicture(dir, path)).toEqual({ problem: 'outside' })
    expect(await readPicture(dir, path, confirm)).toEqual({ problem: 'outside' })
    expect(confirm).toHaveBeenLastCalledWith(other)
  }
  expect(await readPicture(dir, 'link.png', async () => true)).toEqual({ data })
})

test('가짜 확장자, 디렉터리, 대용량, 외부 주소, 없는 파일은 원문을 반환하지 않는다', async () => {
  const dir = setup()
  writeFileSync(join(dir, 'fake.png'), '<svg onload="alert(1)"/>')
  mkdirSync(join(dir, 'folder.jpg'))
  writeFileSync(join(dir, 'large.png'), png)
  truncateSync(join(dir, 'large.png'), PREVIEW_LIMIT + 1)
  for (const path of ['fake.png', 'folder.jpg', 'https://invalid/image.png', 'file://remote/abc.png', 'javascript:a.jpg', 'name.svg']) {
    expect(await readPicture(dir, path)).toEqual({ problem: 'format' })
  }
  expect(await readPicture(dir, 'large.png')).toEqual({ problem: 'large' })
  expect(await readPicture(dir, 'lost.png')).toEqual({ problem: 'missing' })
})

test('이미지 원본은 세션별로만 열리고 용량 한도 또는 세션 삭제 시 사라진다', () => {
  const store = createPictureStore(data.length)
  const id = store.keep('a', data)
  expect(store.get('a', id)).toEqual({ data })
  expect(store.get('b', id)).toEqual({ problem: 'expired' })
  const second = store.keep('b', data)
  expect(store.get('a', id)).toEqual({ problem: 'expired' })
  store.drop('b')
  expect(store.get('b', second)).toEqual({ problem: 'expired' })
})

test('자동 표시할 그림도 원본과 같은 프로젝트 경계를 검사한다', async () => {
  const dir = setup()
  const outside = join(dir, '..', 'private.png')
  writeFileSync(outside, png)
  writeFileSync(join(dir, 'good.png'), png)
  symlinkSync(outside, join(dir, 'symlink.png'))
  expect(await readPicture(dir, 'good.png', undefined, true)).toEqual({ data })
  for (const path of [outside, '../private.png', 'symlink.png']) {
    expect(await readPicture(dir, path, undefined, true)).toEqual({ problem: 'outside' })
  }
})

test('사진 앱에서 가져온 TIFF는 프로젝트 밖 접근 승인 후 PNG로 표시한다', async () => {
  const sharp = (await import('sharp')).default
  const dir = setup()
  const external = join(dir, '..', '100% 원본 #2.tiff')
  const bytes = await sharp({ create: { width: 18, height: 28, channels: 3, background: '#aabbcc' } }).tiff().toBuffer()
  writeFileSync(external, bytes)
  expect(await readPicture(dir, external)).toEqual({ problem: 'outside' })
  const result = await readPicture(dir, external, async () => true)
  expect(result).toMatchObject({ data: expect.stringMatching(/^data:image\/png;base64,/) })
})

test('PNG 서명이 정상이어도 해독할 수 없는 원본을 성공으로 표시하지 않는다', async () => {
  const dir = setup()
  writeFileSync(join(dir, 'truncated.png'), png.subarray(0,65))
  expect(await readPicture(dir,'truncated.png')).toEqual({ problem:'format' })
})
