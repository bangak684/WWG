import { afterEach, expect, test, vi } from 'vitest'
import { attachmentProblem, mediaOf } from './dropFiles'
import { dropped, pasted, endPictureDrag, startPictureDrag } from './imageDrop'

const src = 'data:image/png;base64,iVBORw0KGgo='
const file = (name = '원본.png', type = 'image/png') => new File(['image'], name, { type })
function transfer(files: File[] = [], items: File[] = []): DataTransfer {
  const store = new Map<string, string>()
  return {
    files, items: items.map(item => ({ kind: 'file', getAsFile: () => item })),
    get types() { return [...store.keys(), ...(files.length || items.length ? ['Files'] : [])] },
    setData: (key: string, value: string) => store.set(key, value),
    getData: (key: string) => store.get(key) ?? '',
    clearData: () => store.clear(),
  } as unknown as DataTransfer
}

afterEach(() => { endPictureDrag(); vi.unstubAllGlobals() })

test('Finder의 파일을 순서대로 받고 파일 목록이 비어 있으면 항목에서 원본을 읽는다', () => {
  const files = [file(), file('두 번째.webp', 'image/webp')]
  const dt = transfer(files, files)
  dt.setData('text/uri-list', 'file:///some/path.png')
  expect(dropped(dt)?.files).toEqual(files)
  expect(dropped(transfer([], files))?.files[0]).toBe(files[0])
})

test('다른 대화의 결과는 파일로 복사하고 동일 이미지 대화만 작업 번호를 재사용한다', async () => {
  const dt = transfer()
  const result = { thread: 'one', job: 'job', file: { id: 'ref', name: '이미지.png', size: 8 } }
  startPictureDrag(dt, src, '/tmp/이미지.png', result)
  expect(dropped(dt, 'one')).toEqual({ files: [], result })
  expect(() => dropped(dt, 'one')).toThrow('다시')
  startPictureDrag(dt, src, '/tmp/이미지.png', result)
  const item = dropped(dt, 'another')
  expect(item?.result).toBeUndefined()
  expect(item?.files[0]).toMatchObject({ name: '이미지.png', type: 'image/png', size: 8 })
  expect(new Uint8Array(await item!.files[0].arrayBuffer())[0]).toBe(137)
})

test('외부에서 임의로 지정한 작업 참조를 신뢰하지 않는다', () => {
  const dt = transfer()
  dt.setData('application/x-wwg-picture', 'not-a-token')
  expect(() => dropped(dt, 'one')).toThrow('다시')
})

test('웹 이미지가 주소뿐이면 첨부할 때만 다운로드를 요청한다', async () => {
  const importPicture = vi.fn(async () => ({ data: src }))
  vi.stubGlobal('window', { wwg: { importPicture } })
  const dt = transfer()
  dt.setData('text/html', '<img src="' + src + '">')
  expect(dropped(dt)?.files[0].type).toBe('image/png')
  dt.setData('text/html', '<img src="https://example.test/pic.png">')
  const web = dropped(dt)
  expect(importPicture).not.toHaveBeenCalled()
  expect(await web?.loadFile?.()).toMatchObject({ name: '웹 이미지.png', type: 'image/png' })
  expect(importPicture).toHaveBeenCalledWith('https://example.test/pic.png', 'attach')
  dt.clearData()
  dt.setData('text/uri-list', '# comment\r\n' + src)
  expect(dropped(dt)?.files[0].name).toBe('이미지.png')
  dt.setData('text/uri-list', 'https://example.test/page')
  expect(dropped(dt)).toBeNull()
  dt.clearData()
  dt.setData('text/plain', '글을 옮기는 중')
  expect(dropped(dt)).toBeNull()
})

test('알 수 없는 MIME은 확장자로 판단하고 일반 채팅의 장수, 용량, 형식을 함께 확인한다', () => {
  expect(mediaOf(file('a.JPEG', ''))).toBe('image/jpeg')
  expect(mediaOf(file('a.WebP', 'application/octet-stream'))).toBe('image/webp')
  expect(mediaOf(file('a.JPG', 'image/jpg'))).toBe('image/jpeg')
  expect(attachmentProblem([file(), file('문서.txt', 'text/plain')], 'chat', 4)).toBeNull()
  expect(attachmentProblem([file(), file()], 'chat', 4)).toContain('5장')
  expect(attachmentProblem([file(), file('사진.heic', 'image/heic')], 'chat', 2)).toContain('PNG')
  expect(attachmentProblem([new File([], '사진.png')], 'chat', 0)).toContain('빈 이미지')
  const boundary = { name: '원본.png', size: 50 * 1024 ** 2, type: 'image/png' } as File
  for (const target of ['chat', 'image', 'remote'] as const) {
    expect(attachmentProblem([boundary], target, 0)).toBeNull()
    expect(attachmentProblem([{ ...boundary, size: boundary.size + 1 } as File], target, 0)).toContain('50MB')
  }
  expect(attachmentProblem([{ name: '문서.pdf', type: 'application/pdf', size: 8 * 1024 ** 2 + 1 } as File], 'remote', 0)).toContain('8MB')
})

test('GPT 이미지 대화는 한 장, Dot과 ChatGPT 앱은 여섯 개까지 받는다', () => {
  expect(attachmentProblem([file()], 'image', 0)).toBeNull()
  expect(attachmentProblem([file()], 'image', 1)).toContain('기존')
  expect(attachmentProblem([file(), file()], 'image', 0)).toContain('한 장')
  expect(attachmentProblem([file('a.gif', 'image/gif')], 'image', 0)).toContain('PNG')
  expect(attachmentProblem([file()], 'remote', 5)).toBeNull()
  expect(attachmentProblem([file()], 'remote', 6)).toContain('6개')
})

test('미리보기를 끌어 놓을 때만 원본을 읽고, 축소된 WebP 파일을 첨부하지 않는다', async () => {
  let reads = 0
  const dt = transfer()
  const load = async () => { reads++; return src }
  startPictureDrag(dt, 'data:image/webp;base64,YQ==', '원본.png', undefined, load)
  const item = dropped(dt)
  expect(reads).toBe(0)
  expect(item?.files).toEqual([])
  expect(await item?.loadFile?.()).toMatchObject({ name: '원본.png', type: 'image/png', size: 8 })
  expect(reads).toBe(1)
  expect(() => dropped(dt)).toThrow('다시')
})

test('드롭과 붙여넣기는 이미지 주소와 일반 텍스트를 구분하고 취소 시 첨부하지 않는다', async () => {
  const importPicture = vi.fn(async () => ({ problem: 'cancelled' }))
  vi.stubGlobal('window', { wwg: { importPicture } })
  const dt = transfer()
  dt.setData('text/html', '<a href="https://shop.test"><img src="https://img.test/file?id=1&amp;size=full"></a>')
  dt.setData('text/uri-list', 'https://shop.test')
  expect(await pasted(dt)?.loadFile?.()).toBeNull()
  expect(importPicture).toHaveBeenCalledWith('https://img.test/file?id=1&size=full', 'attach')
  dt.setData('text/plain', '설명이 있는 일반 글')
  expect(pasted(dt)).toBeNull()
  const only = transfer()
  only.setData('text/uri-list', 'https://img.test/one.avif?how=1')
  importPicture.mockResolvedValue({ problem: 'imageGone' })
  await expect(dropped(only)?.loadFile?.()).rejects.toThrow('만료')
  expect(pasted(only)).toBeNull()
  const direct = transfer([file()])
  direct.setData('text/uri-list', 'https://img.test/one.jpg')
  expect(pasted(direct)?.files[0].name).toBe('원본.png')
  expect(importPicture).toHaveBeenCalledTimes(2)
})

test('내용이 비어 있는 외부 파일은 원본을 확인하고 AVIF와 TIFF에는 변환 경로를 허용한다', () => {
  const dt = transfer([new File([], 'photo.png', { type: 'image/png' })])
  dt.setData('text/html', '<img src="https://example.test/original">')
  expect(dropped(dt)?.loadFile).toBeTypeOf('function')
  for (const name of ['photo.tiff', 'photo.avif']) {
    expect(attachmentProblem([file(name, '')], 'image', 0)).toBeNull()
    expect(attachmentProblem([file(name, '')], 'chat', 0)).toBeNull()
  }
})
