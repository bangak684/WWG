import type { Job } from '../../shared/desk'
import { createContext, isValidElement, useContext, useState, type ReactNode } from 'react'
import { isLocalLink, isSafeExternalUrl, type RevealResult } from '../../shared/links'
import { PictureSession } from './Picture'
import { Glyph } from './Mark'

const problems = {
  invalid: '이 파일 주소는 사용할 수 없습니다.',
  missing: '파일이나 폴더를 찾을 수 없습니다.',
  failed: 'Finder에서 표시하지 못했습니다. 경로와 접근 권한을 확인하세요.',
}

export function FileLink({ href, children }: { href: string; children: ReactNode }) {
  const session = useContext(PictureSession)
  const [result, setResult] = useState<RevealResult | 'busy'>()
  if (!session || !isLocalLink(href)) return <>{children}</>
  let label = href
  try { label = decodeURI(href) } catch { /* 잘못된 퍼센트 이스케이프는 원문을 표시한다. */ }
  async function show() {
    setResult('busy')
    try { setResult(await window.wwg.revealLink(session, href)) }
    catch { setResult('failed') }
  }
  return <>
    <button type="button" className="file-link" title={'Finder에서 보기 · ' + label} disabled={result === 'busy'} onClick={show}>
      <Glyph name="folder" size={13} />{children}
    </button>
    {(result === 'failed' || result === 'missing' || result === 'invalid') &&
      <span role="status" className="link-problem">{problems[result]}</span>}
  </>
}

// 글 전체를 마크다운으로 바꾸지 않고 주소만 감싼다. 줄바꿈과 복사할 원문을 보존한다.
const addresses = /(?:^|[\s(<\[{'"“‘「【（\x60:：])((?:https?:\/\/|www\.|(?:localhost|127\.0\.0\.1):\d{1,5}\b|file:\/\/\/|\/(?:Users|Volumes|private|tmp|Library|Applications|opt|var)\/|(?:~|\.{1,2})\/)[^\s<>"'“”‘’「」【】（）\x60]*)/gi

function trimEnd(value: string) {
  // 괄호가 URL 자체에 들어가는 경우는 남긴다.
  const excess: Record<string, number> = { ')': 0, ']': 0, '}': 0 }
  for (const ch of value) {
    if (ch === '(') excess[')']--
    if (ch === '[') excess[']']--
    if (ch === '{') excess['}']--
    if (ch === ')' || ch === ']' || ch === '}') excess[ch]++
  }
  let end = value.length
  while (end) {
    const c = value[end - 1]
    if (excess[c] > 0) excess[c]--
    else if (!'.,!?;:，。！？；：…'.includes(c)) break
    end--
  }
  return value.slice(0, end)
}

export function webAddress(value: string) {
  const href = /^www\./i.test(value) ? 'https://' + value : /^(localhost|127\.0\.0\.1):\d+/i.test(value) ? 'http://' + value : value
  return isSafeExternalUrl(href) ? href : null
}

export function linkedText(text: string, files = true): ReactNode {
  const parts: ReactNode[] = []
  let offset = 0
  for (const match of text.matchAll(addresses)) {
    const label = trimEnd(match[1])
    const href = webAddress(label)
    if (!href && (!files || !isLocalLink(label))) continue
    const start = match.index + match[0].length - match[1].length
    if (offset < start) parts.push(text.slice(offset, start))
    parts.push(href
      ? <a key={start} href={href} target="_blank" rel="noreferrer">{label}</a>
      : <FileLink key={start} href={label}>{label}</FileLink>)
    offset = start + label.length
  }
  if (!offset) return text
  if (offset < text.length) parts.push(text.slice(offset))
  return parts
}

// 기존 링크 안의 코드나 예제 블록은 건드리지 않고, 문단 안의 인라인 코드만 검사한다.
function linkedChild(child: ReactNode, files: boolean): ReactNode {
  if (typeof child === 'string') return linkedText(child, files)
  if (!isValidElement<{ children?: ReactNode }>(child) || child.type !== 'code') return child
  const value = child.props.children
  if (typeof value !== 'string' || !value || value.includes('\n')) return child
  const href = webAddress(value)
  if (href && !/\s/.test(value)) return <code key={child.key}><a href={href} target="_blank" rel="noreferrer">{value}</a></code>
  if (!files || !isLocalLink(value)) return child
  const path = /^(?:file:\/\/\/|\/|~\/|\.{1,2}\/|[\p{L}\p{N}_.-]+\/)/iu.test(value)
  const filename = /^[^\s/]+\.(?:html?|md|txt|pdf|docx?|xlsx?|pptx?|csv|zip|tsx?|jsx?|css|py|json|ya?ml|log)(?::\d+(?::\d+)?)?$/i.test(value)
  return path || filename ? <code key={child.key}><FileLink href={value}>{value}</FileLink></code> : child
}

export function linkedChildren(children: ReactNode, files = true): ReactNode {
  return Array.isArray(children) ? children.map(child => linkedChild(child, files)) : linkedChild(children, files)
}

// 에이전트가 공백을 이스케이프하지 않은 경로도 마크다운의 <경로> 문법으로 읽는다.
export function spacedLinks(text: string): string {
  if (!text.includes('](') || !text.includes(' ')) return text
  let fence = ''
  return text.split('\n').map(line => {
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ''
      return line
    }
    if (fence || /^ {4}/.test(line) || !line.includes('](')) return line
    let inline = ''
    return line.split(/(\x60+)/).map((part, i) => {
      if (i % 2) {
        if (!inline) inline = part
        else if (part === inline) inline = ''
        return part
      }
      if (inline) return part
      return part.replace(/\]\(((?:(?:https?|file):\/\/|sandbox:\/mnt\/data\/|\.{0,2}\/|~\/|[\p{L}\p{N}_.-]+\/)[^()<>"\n]{1,4096})\)/giu,
        (all, ref: string) => ref.includes(' ') && !/\s'/.test(ref) && ref === ref.trim() ? '](<' + ref + '>)' : all)
    }).join('')
  }).join('\n')
}

// 원격 경로는 Mac의 파일 경로가 아니다. 해당 답변과 함께 실제로 받은 결과 파일만 저장한다.
export const ReplyFiles = createContext<Pick<Job, 'id' | 'artifacts'> | undefined>(undefined)

export function ResultLink({ href, children }: { href: string; children: ReactNode }) {
  const job = useContext(ReplyFiles)
  const [status, setStatus] = useState<'busy' | 'error' | null>(null)
  let name = ''
  try { name = decodeURIComponent(href.split(/[?#]/, 1)[0].split('/').pop() ?? '') } catch { /* 잘못된 주소 */ }
  const matches = job?.artifacts.filter(f => f.name.normalize() === name.normalize())
  if (!job || !name || !matches?.length) return <>{children}<span className="link-problem">이 답변에 파일이 첨부되지 않았습니다.</span></>
  if (matches.length !== 1) return <>{children}<span className="link-problem">같은 이름의 결과가 여러 개입니다. 첨부 목록에서 선택하세요.</span></>
  const save = async () => {
    setStatus('busy')
    try {
      await window.wwg.desk({ type: 'save', id: job.id, file: matches[0].id })
      setStatus(null)
    } catch { setStatus('error') }
  }
  return <>
    <button type="button" className="file-link" title={'결과 파일 저장 · ' + name} disabled={status === 'busy'} onClick={save}>
      <Glyph name="file" size={13} />{children}
    </button>
    {status === 'error' && <span role="status" className="link-problem">파일을 저장하지 못했습니다. 다시 눌러 주세요.</span>}
  </>
}
