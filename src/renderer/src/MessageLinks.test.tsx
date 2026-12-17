import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { Prose, RemoteReply } from './Chat'
import { linkedText } from './MessageLinks'
import { PictureSession } from './Picture'

vi.mock('./Settings', () => ({}))

const sent = (text: string) => renderToStaticMarkup(<PictureSession.Provider value="local">{linkedText(text)}</PictureSession.Provider>)
const reply = (text: string) => renderToStaticMarkup(<PictureSession.Provider value="local"><Prose text={text}/></PictureSession.Provider>)

test('보낸 글의 원문과 줄바꿈을 유지하며 괄호, 문장 부호와 웹 주소를 구분한다', () => {
  const text = '  **그대로**\n(https://example.com/a_(b)?q=검색&sort=asc#위치), www.example.org/안녕.\nhttp://localhost:5173/확인! 127.0.0.1:3000'
  const html = sent(text)
  expect(html).toContain('href="https://example.com/a_(b)?q=검색&amp;sort=asc#위치" target="_blank" rel="noreferrer"')
  expect(html).toContain('href="https://www.example.org/안녕"')
  expect(html).toContain('href="http://localhost:5173/확인"')
  expect(html).toContain('href="http://127.0.0.1:3000"')
  expect(html.replace(/<[^>]+>/g, '').replaceAll('&amp;', '&')).toBe(text)
  expect(sent('https://example.org/pic.png')).not.toContain('<img')
})

test('파일은 Finder 단추로 보이고 세션이 없는 응답이나 원격 응답에는 붙지 않는다', () => {
  const text = '[기록](file:///Users/name/verification.txt) [문서](<./자료/새 문서.md#L2>) [폴더](/Users/me/demo)\n\nfile:///tmp/report.txt'
  const html = reply(text)
  expect(html.match(/class="file-link"/g)).toHaveLength(4)
  expect(html).toContain('Finder에서 보기 · file:///Users/name/verification.txt')
  expect(html).toContain('문서</button>')
  expect(html).not.toContain('href="file:')
  expect(html).not.toContain('href=""')
  expect(sent('file:///Users/name/abc%20def.md /tmp/hello.txt')).toContain('class="file-link"')
  expect(renderToStaticMarkup(<Prose text={text}/>)).not.toContain('class="file-link"')
  expect(renderToStaticMarkup(<RemoteReply text={text}/>)).not.toContain('class="file-link"')
})

test('일반 답변의 웹 주소와 이미지 링크를 유지하고 코드 블록의 예시는 건드리지 않는다', () => {
  const html = reply('[문서](https://example.org/index) [![표지](https://static.example.org/art.png)](https://example.org/item) [그림](file:///tmp/시안.png)\n\n' +
    '접속 \x60http://localhost:5173\x60, localhost:8080\n\n~~~txt\nhttps://example.org/sample\n~~~')
  expect(html).toContain('href="https://example.org/index"')
  expect(html).toContain('href="https://example.org/item"')
  expect(html).toContain('class="picture"')
  expect(html).toContain('href="http://localhost:5173"')
  expect(html).toContain('href="http://localhost:8080"')
  expect(html).not.toContain('href="https://example.org/sample"')
  expect(html).not.toContain('<img')
})

test('실행 주소와 네트워크 파일은 빈 링크로도 표시하지 않는다', () => {
  for (const bad of ['javascript:bad', 'file://machine/tmp/file', '//host/share', 'data:text/html,hello', 'mailto:unknown@example.org', 'https://user:pass@example.org/', 'vscode://file/xyz']) {
    const html = reply('[제목](' + bad + ')')
    expect(html).toContain('제목')
    expect(html).not.toContain('href=')
    expect(html).not.toContain('class="file-link"')
  }
})

test('에이전트의 인라인 경로·줄 번호·공백과 제목 속 코드를 중복 없이 처리한다', () => {
  const html = reply('[파일](file:///Users/test/한 글.txt) [페이지](./결과/첫 보고서.html) [줄 번호](README.md:32)\n\n' +
    '\x60/Users/test/새 문서.pdf\x60 \x60docs/결과.md\x60 \x60src/Chat.tsx:38:2\x60 \x60report.html\x60\n\n' +
    '[\x60https://example.org/item\x60](https://example.org/item) [코드](http://localhost:5173/내 페이지.html)')
  expect(html.match(/class="file-link"/g)).toHaveLength(7)
  expect(html).toContain('Finder에서 보기 · file:///Users/test/한 글.txt')
  expect(html).toContain('Finder에서 보기 · ./결과/첫 보고서.html')
  expect(html).toContain('Finder에서 보기 · /Users/test/새 문서.pdf')
  expect(html.match(/href="https:\/\/example.org\/item"/g)).toHaveLength(1)
  expect(html).toContain('href="http://localhost:5173/%EB%82%B4%20')
  expect(reply('~~~\n[예시](./path with spaces.html)\n~~~')).toContain('[예시](./path with spaces.html)')
  expect(reply('~~~\n[예시](./path with spaces.html)\n~~~')).not.toContain('class="file-link"')
})

test('원격 파일 링크는 같은 답변에 실제로 붙은 결과만 저장할 수 있다', () => {
  const text = '[파일](sandbox:/mnt/data/%EA%B2%B0%EA%B3%BC.pdf) [없음](sandbox:/mnt/data/missing.pdf) [로컬](file:///Users/name/test)'
  const file = { id: 'file-1', name: '결과.pdf', size: 123 }
  const remote = (artifacts: typeof file[]) => renderToStaticMarkup(<RemoteReply text={text} job={{ id: 'job-1', artifacts }} />)
  const html = remote([file])
  expect(html).toContain('결과 파일 저장 · 결과.pdf')
  expect(html.match(/class="file-link"/g)).toHaveLength(1)
  expect(html).toContain('이 답변에 파일이 첨부되지 않았습니다.')
  expect(html).not.toContain('href=')
  expect(html).not.toContain('file:///')
  expect(remote([])).not.toContain('<button')
  expect(remote([file, { ...file, id: 'file-2' }])).not.toContain('<button')
})
