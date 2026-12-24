import { isLocalLink, isSafeExternalUrl } from './links'
import { isPicturePath, pictureDataUrl, pictureOf } from './pictures'

// 도구가 파일을 반환할 때만 해석한다. 일반 명령이나 로그의 모든 경로를 열지 않는다.
const LIMIT = 8
const SIZE = 128 * 1024
export type ToolPictureContext =
  | { kind: 'document'; folders: string[] }
  | { kind: 'web'; url: string }
  | { kind: 'read-image'; file: string }
  | { kind: 'present' }
const PATH_KEYS = ['path', 'file', 'file_path', 'filePath', 'image_path', 'imagePath', 'output_path', 'outputPath', 'screenshotPath', 'uri', 'image_url', 'imageUrl', 'url']
const CHILD_KEYS = ['content', 'result', 'output', 'structuredContent', 'stdout', 'artifacts', 'files', 'images', 'image', 'screenshot']
const OUTPUT = /^(?:screenshot|image|output|saved(?:\s+image)?|file saved|result|created|캡처|스크린샷|이미지|출력(?: 파일)?|결과(?: 파일)?|저장(?: 위치| 경로| 완료)?)(?:\s+(?:saved|written|created))?(?:\s+(?:to|as|at))?(?:\s*[:：=]\s*|\s+)(.+)$/i

export function toolPicturePath(raw: string, explicit = false) {
  if (raw.length > 8196) return
  const path = raw.trim().replace(/^(?:<(.+)>|`(.+)`|"(.+)"|'(.+)')$/, '$1$2$3$4')
  if (!path || /^!?\[.*?\]\(/.test(path) || path.length > (/^https:\/\//i.test(path) ? 8192 : 4096) || !isPicturePath(path) || /[<>"`\n\r]/.test(path)) return
  if (isSafeExternalUrl(path)) return path
  if (!isLocalLink(path)) return
  if (!explicit && /\s/.test(path) && !/^(?:file:\/\/\/|\.{0,2}\/|[^\s/]+\/)/i.test(path)) return
  return path
}

function webPicture(path: string, base: string, image = false) {
  if (!path || path === '[이미지]' || /^!?\[.*?\]\(/.test(path) || /[\x00-\x1f\x7f\\]/.test(path)) return
  try {
    const url = new URL(path.replaceAll('&amp;', '&'), base || undefined)
    if (url.href.length > 8192 || !isSafeExternalUrl(url.href)) return
    // CDN은 파일명이나 확장자 없이 그림을 제공하기도 한다.
    if (isPicturePath(url.href) || (image && !/\.svgz?$/i.test(url.pathname))) return url.href
  } catch { /* 기준 주소가 없는 상대 경로나 잘못된 URI는 무시한다. */ }
}

// ACP 구현마다 결과 객체의 감싸는 방식이 달라 파일 관련 필드만 제한된 깊이로 본다.
export function outputPictures(raw: unknown, context?: ToolPictureContext): string[] {
  const refs = new Set<string>()
  let budget = 120
  function visit(val: unknown, depth: number, pathField = false) {
    if (depth > 5 || budget-- <= 0 || refs.size >= LIMIT) return
    if (typeof val === 'string') {
      const ref = val.startsWith('data:') ? pictureDataUrl(val) : toolPicturePath(val, pathField)
      if (ref) {
        const resolved = context?.kind === 'web' && !ref.startsWith('data:') ? webPicture(ref, context.url) : ref
        if (resolved) refs.add(resolved)
      } else if (val.length <= SIZE && !val.startsWith('data:')) {
        for (const item of toolPictures(val, false, context).refs) refs.add(item)
      }
      return
    }
    if (!val || typeof val !== 'object') return
    if (Array.isArray(val)) {
      for (const item of val.slice(0, 36)) visit(item, depth + 1)
      return
    }
    const obj = val as Record<string, unknown>
    const pic = pictureOf(obj)
    if (pic) { refs.add(pic); return }
    if (obj.type === 'text' && typeof obj.text === 'string') {
      if (obj.text.length <= SIZE) for (const ref of toolPictures(obj.text, false, context).refs) refs.add(ref)
      return
    }
    if (obj.type === 'diff' || obj.type === 'terminal') return
    for (const key of PATH_KEYS) if (Object.hasOwn(obj, key)) visit(obj[key], depth + 1, true)
    for (const key of CHILD_KEYS) if (Object.hasOwn(obj, key)) visit(obj[key], depth + 1)
  }
  visit(raw, 0)
  return [...refs].slice(0, LIMIT)
}

export function toolPictures(raw: string, parseJson = true, context?: ToolPictureContext) {
  const refs = new Set<string>()
  const alternatives = new Map<string, string[]>()
  // 문서 한 페이지에 연속으로 실린 그림도 본문의 미리보기와 같은 수까지 보여 준다.
  const limit = context?.kind === 'document' || context?.kind === 'web' ? 12 : LIMIT
  const add = (path: string, explicit = false, markdown?: 'image' | 'link') => {
    if (refs.size >= limit) return
    if (context?.kind === 'web') {
      const ref = webPicture(path, context.url, markdown === 'image')
      if (ref) refs.add(ref)
      return
    }
    const ref = markdown === 'image' && isSafeExternalUrl(path)
      ? webPicture(path, '', true) : toolPicturePath(path, explicit)
    if (!ref) return
    if (markdown && context?.kind === 'document' && !/^(?:[a-z][\w+.-]*:|\/|~\/)/i.test(ref)) {
      const paths = context.folders.map(folder => folder === '.' ? ref : folder.replace(/\/$/, '') + '/' + ref)
        .filter(path => isLocalLink(path) && isPicturePath(path))
      if (!paths.length) return
      refs.add(paths[0])
      if (paths.length > 1) alternatives.set(paths[0], paths.slice(1))
    } else refs.add(ref)
  }
  // 긴 data URL이 글자 수 제한에 잘리기 전에 그림으로 분리한다.
  const text = /data:image\//i.test(raw) ? raw.replace(/data:image\/[\w.+-]+;base64,[^\s)"'<>`\]}]*/gi, value => {
    const data = refs.size < LIMIT && pictureDataUrl(value)
    if (data) refs.add(data)
    return '[이미지]'
  }) : raw
  const scan = text.length > SIZE ? text.slice(0, SIZE / 2) + '\n…\n' + text.slice(-SIZE / 2) : text
  const body = scan.trim()
  if (parseJson && context?.kind !== 'web' && text.length <= SIZE && /^(?:\{|\[)/.test(body)) {
    try {
      for (const ref of outputPictures(JSON.parse(body))) if (refs.size < LIMIT) refs.add(ref)
      return { text, refs: [...refs], alternatives }
    } catch { /* 링크나 일반 텍스트도 대괄호로 시작할 수 있다. */ }
  }
  // 첫 줄의 들여쓰기도 코드 예시 여부를 구분하는 정보다.
  const lines = scan.split(/\r?\n/).filter(line => line.trim())
  if (lines.every(line => toolPicturePath(line))) {
    for (const line of lines.slice(0, LIMIT)) add(line)
    return { text, refs: [...refs], alternatives }
  }
  let fence = ''
  for (const line of lines) {
    if (refs.size >= limit) break
    if (line.length > 8192) continue
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ''
      continue
    }
    // web_fetch가 중첩 목록의 이미지 앞에도 네 칸을 붙인다. 웹에서는 로컬 경로를 열지 않는다.
    if (fence || (/^ {4}/.test(line) && !(context?.kind === 'web' && /^\s+\[?!\[/.test(line)))) continue
    const labeled = context?.kind === 'present' ? /^Presented (.+)$/.exec(line.trim()) : OUTPUT.exec(line.trim())
    if (labeled) {
      // dsh 명령이 Saved a.png b.png 형태로 여러 결과를 한 줄에 나열하기도 한다.
      const files = labeled[1].trim().split(/\s+/)
      if (files.length > 1 && files.every(file => toolPicturePath(file))) {
        for (const file of files.slice(0, limit)) add(file, true)
      } else add(labeled[1], true)
    }
    for (const link of line.matchAll(/!?\[[^\]\n]{0,256}\]\(\s*(?:<([^>\n]+)>|([^) \n]+))(?:\s+"[^"]*")?\s*\)/g)) {
      add(link[1] ?? link[2], true, link[0].startsWith('!') ? 'image' : 'link')
    }
  }
  return { text, refs: [...refs], alternatives }
}
