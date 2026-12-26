import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSafeExternalUrl } from '../shared/links'
import { toolPicturePath, type ToolPictureContext } from '../shared/toolPictures'

const document = /\.(?:md|mdx|markdown)$/i

// 명령을 실행하거나 폴더를 검색하지 않는다. 실제로 읽은 문서의 리터럴 경로만 후보로 삼는다.
export function documentFolders(command: string, cwd: string): string[] {
  const folders = new Set<string>()
  if (command.length > 16_384 || /\x60|\$\(|<<|[\r\n]/.test(command)) return []
  for (const part of command.split(/&&|\|\||[;|]/)) {
    const words = part.match(/"[^"]*"|'[^']*'|[^\s"']+/g)
    if (!words?.length) continue
    const program = words.shift()!.split('/').pop()
    if (!program || !['cd', 'cat', 'sed', 'head', 'tail', 'grep', 'rg'].includes(program)) continue
    for (const word of words) {
      const value = word.replace(/^(['"])(.*)\1$/, '$2')
      if (!value || value.startsWith('-') || /[\x00-\x1f\x7f\x60$*?<>\\]/.test(value)) continue
      const path = isAbsolute(value) || value.startsWith('~/') ? value : join(cwd, value)
      if (program === 'cd') { cwd = path; break }
      if (document.test(path)) folders.add(dirname(path))
      if (folders.size >= 8) return [...folders]
    }
  }
  return [...folders]
}

// dsh acp는 도구 종류를 모두 other로 보내고 이름과 인자는 시작 이벤트에만 싣는다.
export function toolPictureContext(call: Record<string, unknown>, output: string): ToolPictureContext | undefined {
  const title = typeof call.title === 'string' ? call.title.trim().toLowerCase() : ''
  const input = call.rawInput && typeof call.rawInput === 'object' ? call.rawInput as Record<string, unknown> : {}
  if (title === 'present') return { kind: 'present' }
  if (/^(?:read|view)[_-]image$/.test(title)) {
    const path = input.file_path ?? input.path ?? input.filePath
    const file = typeof path === 'string' && toolPicturePath(path, true)
    if (file && !isSafeExternalUrl(file)) return { kind: 'read-image', file }
  }
  if (title === 'web_fetch' || title === 'webfetch' || call.kind === 'fetch') {
    // 리디렉션 뒤에 도착한 문서가 기준이다. 기준 주소가 없더라도 웹 응답을 로컬 파일로 열지 않는다.
    const final = /^Fetched (https?:\/\/\S{1,8192}) \(HTTP \d{3}\)\r?(?:\n|$)/i.exec(output)?.[1]
    const url = final ?? (typeof input.url === 'string' ? input.url : '')
    return { kind: 'web', url: url.length <= 8192 && isSafeExternalUrl(url) ? url : '' }
  }
  if (!output.includes('](')) return
  if (call.kind === 'read' || title === 'read' || title === 'read_file') {
    const file = input.file_path ?? input.filePath ?? input.path
    if (typeof file !== 'string' || !document.test(file)) return
    try {
      const path = /^file:\/\/\//i.test(file) ? fileURLToPath(file) : file
      return { kind: 'document', folders: [dirname(path)] }
    } catch { return }
  }
  if ((title === 'bash' || call.kind === 'execute') && typeof input.command === 'string') {
    const dir = input.cwd ?? input.workdir ?? input.working_directory
    const folders = documentFolders(input.command, typeof dir === 'string' ? dir : '.')
    if (folders.length) return { kind: 'document', folders }
  }
}
