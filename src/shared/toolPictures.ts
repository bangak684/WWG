import { isLocalLink, isSafeExternalUrl } from './links'
import { isPicturePath, pictureDataUrl, pictureOf } from './pictures'

// 도구가 파일을 반환할 때만 해석한다. 일반 명령이나 로그의 모든 경로를 열지 않는다.
const LIMIT = 8
const SIZE = 128 * 1024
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

// ACP 구현마다 결과 객체의 감싸는 방식이 달라 파일 관련 필드만 제한된 깊이로 본다.
export function outputPictures(raw: unknown): string[] {
  const refs = new Set<string>()
  let budget = 120
  function visit(val: unknown, depth: number, pathField = false) {
    if (depth > 5 || budget-- <= 0 || refs.size >= LIMIT) return
    if (typeof val === 'string') {
      const ref = val.startsWith('data:') ? pictureDataUrl(val) : toolPicturePath(val, pathField)
      if (ref) refs.add(ref)
      else if (val.length <= SIZE && !val.startsWith('data:')) {
        for (const item of toolPictures(val, false).refs) refs.add(item)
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
      if (obj.text.length <= SIZE) for (const ref of toolPictures(obj.text, false).refs) refs.add(ref)
      return
    }
    if (obj.type === 'diff' || obj.type === 'terminal') return
    for (const key of PATH_KEYS) if (Object.hasOwn(obj, key)) visit(obj[key], depth + 1, true)
    for (const key of CHILD_KEYS) if (Object.hasOwn(obj, key)) visit(obj[key], depth + 1)
  }
  visit(raw, 0)
  return [...refs].slice(0, LIMIT)
}

export function toolPictures(raw: string, parseJson = true) {
  const refs = new Set<string>()
  const add = (path: string, explicit = false) => {
    if (refs.size >= LIMIT) return
    const ref = toolPicturePath(path, explicit)
    if (ref) refs.add(ref)
  }
  // 긴 data URL이 글자 수 제한에 잘리기 전에 그림으로 분리한다.
  const text = /data:image\//i.test(raw) ? raw.replace(/data:image\/[\w.+-]+;base64,[^\s)"'<>`\]}]*/gi, value => {
    const data = refs.size < LIMIT && pictureDataUrl(value)
    if (data) refs.add(data)
    return '[이미지]'
  }) : raw
  const scan = text.length > SIZE ? text.slice(0, SIZE / 2) + '\n…\n' + text.slice(-SIZE / 2) : text
  const body = scan.trim()
  if (parseJson && text.length <= SIZE && /^(?:\{|\[)/.test(body)) {
    try {
      for (const ref of outputPictures(JSON.parse(body))) if (refs.size < LIMIT) refs.add(ref)
      return { text, refs: [...refs] }
    } catch { /* 링크나 일반 텍스트도 대괄호로 시작할 수 있다. */ }
  }
  const lines = body.split(/\r?\n/)
  if (lines.every(line => toolPicturePath(line))) {
    for (const line of lines.slice(0, LIMIT)) add(line)
    return { text, refs: [...refs] }
  }
  let fence = ''
  for (const line of lines) {
    if (refs.size === LIMIT) break
    if (line.length > 8192) continue
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ''
      continue
    }
    if (fence || /^ {4}/.test(line)) continue
    const labeled = OUTPUT.exec(line.trim())
    if (labeled) add(labeled[1], true)
    for (const link of line.matchAll(/!?\[[^\]\n]{0,256}\]\(\s*(?:<([^>\n]+)>|([^) \n]+))(?:\s+"[^"]*")?\s*\)/g)) {
      add(link[1] ?? link[2], true)
    }
  }
  return { text, refs: [...refs] }
}
