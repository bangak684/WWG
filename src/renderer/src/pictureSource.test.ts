import { expect, test } from 'vitest'
import { applyOps, toOps } from '../../shared/entries'
import { localPreview, pictureSource, writtenPictures } from './pictureSource'
import { pictureOf, BROKEN_PICTURE } from '../../shared/pictures'
import { groupTurns, toMarkdown } from './chatLogic'

test('프로젝트 파일, 한글 경로, 웹 주소, 직접 첨부 이미지를 구별한다', () => {
  expect(pictureSource('images/%ED%95%9C%20%EA%B8%80.jpg?v=2')).toMatchObject({ type: 'local', ref: 'images/한 글.jpg' })
  expect(pictureSource('file:///tmp/new%20file.png')).toMatchObject({ type: 'local', name: 'new file.png' })
  expect(pictureSource('https://example.com/show?id=1')).toMatchObject({ type: 'remote', host: 'example.com' })
  expect(pictureSource('data:image/png;base64,YWJj')).toMatchObject({ type: 'inline' })
  for (const value of ['//example.com/a.png', 'javascript:evil.png', 'file://host/a.png', 'data:image/svg+xml;base64,YQ==', 'https://me:s@example.org/a.png', 'abc.jpg%00']) {
    expect(pictureSource(value)).toBeNull()
  }
})

test('본문의 경로는 한 번만 표시하고 일반 링크와 코드 블록은 건드리지 않는다', () => {
  const text = '사진은 \x60output/결과 사진.webp\x60입니다.\n/tmp/plot.png\n/tmp/plot.png\n![사진](other.jpg)\n\x60\x60\x60\n./skip.png\n\x60\x60\x60'
  expect(writtenPictures(text)).toEqual(['output/결과 사진.webp', '/tmp/plot.png'])
})

test('MCP 리소스와 지원하지 않는 이미지를 처리한다', () => {
  expect(pictureOf({ type: 'resource', resource: { blob: 'YQ==', mimeType: 'image/webp' } })).toBe('data:image/webp;base64,YQ==')
  expect(pictureOf({ type: 'resource_link', uri: 'file:///project/image.png' })).toBe('file:///project/image.png')
  expect(pictureOf({ type: 'image', source: { type: 'base64', media_type: 'image/svg+xml', data: 'YQ==' } })).toBe(BROKEN_PICTURE)
  expect(pictureOf({ type: 'image', data: 'bad!!', mimeType: 'image/jpeg' })).toBe(BROKEN_PICTURE)
})

test('도구 사이에 받은 사진은 작업 기록을 접어도 보이고 복사할 때 원본은 제외한다', () => {
  const photo = { kind: 'assistant' as const, id: 'pic', text: '', picture: 'attachment:test' }
  const tool = { kind: 'tool' as const, id: 't', name: 'Read', input: {} }
  const items = groupTurns([tool, photo, { ...tool, id: 'end' }])
  expect(items).toContainEqual({ kind: 'entry', entry: photo })
  expect(toMarkdown('예시', [photo])).toContain('(이미지)')
  expect(toMarkdown('예시', [photo])).not.toContain('attachment:')
})

test('도구 실행이 끝나 접혀 있어도 이미지와 경로는 대화의 독립된 항목으로 남는다', () => {
  const call = (id: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } })
  const reply = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'capture',
    content: '캡처 완료\n![시안](out/demo.png)\n저장 위치: out/second.jpg' }] } }
  const messages = [call('before'), call('capture'), reply, call('test'), call('after')]
  const parts = groupTurns(applyOps([], messages.flatMap((m,i) => toOps(m,i))))
  expect(parts.map(item => item.kind)).toEqual(['work', 'entry', 'entry', 'work'])
  expect(parts.slice(1, 3)).toMatchObject([{ entry: { picture: 'out/demo.png' } }, { entry: { picture: 'out/second.jpg' } }])
})

test('서명된 CDN 주소·확장자 없는 이미지 응답과 특수문자가 포함된 로컬 파일을 인식한다', () => {
  const url = 'https://cdn.example.org/image?signature=' + 'abc'.repeat(1540)
  expect(pictureSource(url)).toMatchObject({ type: 'remote', ref: url })
  expect(pictureOf({ type: 'resource_link', mimeType: 'image/jpeg', uri: url })).toBe(url)
  expect(pictureOf({ type: 'image', url })).toBe(url)
  expect(pictureSource('/tmp/100% 완료 #2.tiff')).toMatchObject({ type: 'local', ref: '/tmp/100% 완료 #2.tiff' })
  expect(pictureSource('~/Downloads/one.avif')).toMatchObject({ type: 'local', ref: '~/Downloads/one.avif' })
  expect(pictureSource('img/one%23two.png')).toMatchObject({ type: 'local', ref: 'img/one#two.png' })
})

test('여러 문서의 그림은 있는 파일을 선택하고 이후 원본을 열 때 같은 경로를 사용한다', async () => {
  const tried: string[] = []
  const read = async (ref: string) => {
    tried.push(ref)
    return ref === 'docs/한 글.png' ? { data: 'preview' } : { problem: 'missing' as const }
  }
  const primary = '한 글.png'
  const fallback = ['https://example.org/one.png', '/tmp/one.svg', 'docs/한%20글.png', 'other/한 글.png']
  expect(await localPreview(primary, fallback, read, () => false)).toEqual({ ref: 'docs/한 글.png', reply: { data: 'preview' } })
  expect(tried).toEqual([primary, 'docs/한 글.png'])
  tried.length = 0
  await localPreview(primary, fallback, read, () => true)
  expect(tried).toEqual([primary])
})

test('외부 경로를 만나도 자동 승인을 하지 않고 확인 가능한 후보를 보존한다', async () => {
  const read = async (ref: string) => ref.startsWith('../') ? { problem: 'outside' as const } : { problem: 'missing' as const }
  expect(await localPreview('first.jpg', ['../second.jpg', 'other.jpg'], read, () => false)).toEqual({
    ref: '../second.jpg', reply: { problem: 'outside' },
  })
})

test('하네스 원본이 만료되거나 깨지면 read_image에서 확인한 경로만 다시 시도한다', async () => {
  for (const problem of ['expired', 'format'] as const) {
    const read = async (ref: string) => ref.startsWith('attachment:') ? { problem } : { data:'image' }
    expect(await localPreview('attachment:old', ['assets/card.png'], read, () => false))
      .toEqual({ ref:'assets/card.png', reply:{ data:'image' } })
  }
})
