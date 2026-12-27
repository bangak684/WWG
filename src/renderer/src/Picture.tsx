import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IMAGE_LIMIT } from '../../shared/attachments'
import { imageMessage } from '../../shared/image-import'
import type { PreviewReply } from '../../shared/pictures'
import { startPictureDrag, endPictureDrag, type ResultRef } from './imageDrop'
import { Glyph } from './Mark'
import { localPreview, pictureSource, type Source } from './pictureSource'
import { useBackdropClose } from './useBackdropClose'

export const PictureSession = createContext('')
export const PictureEntry = createContext<string | undefined>(undefined)
const messages = {
  pixels: '해상도가 너무 높아 미리보기를 만들 수 없습니다.',
  large: IMAGE_LIMIT + '를 초과한 이미지입니다.',
  format: '미리 볼 수 없는 이미지입니다.',
  expired: '미리보기가 만료됐습니다. 기록이 있는 세션은 다시 열어 보세요.',
  missing: '파일을 찾거나 읽을 수 없습니다.',
  outside: '프로젝트 밖의 이미지',
}
type Size = { width: number; height: number }

function Viewer({ src, label, size: estimate, close }: { src: string; label: string; size: Size; close: (failed: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const backdrop = useBackdropClose()
  const canvas = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState(estimate)
  const [zoom, setZoom] = useState<number | null>(null)
  const [fit, setFit] = useState(1)
  const scale = zoom ?? fit
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  useLayoutEffect(() => {
    const el = canvas.current!
    const resize = () => setFit(Math.min(el.clientWidth / size.width, el.clientHeight / size.height, 1))
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [size])
  const step = (factor: number) => setZoom(Math.max(Math.min(fit, .1), Math.min(5, scale * factor)))
  const extension = src.startsWith('data:') ? src.slice(11, src.indexOf(';')).replace('jpeg', 'jpg') : ''
  const filename = label.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 96) + '.' + extension
  return createPortal(
    <dialog className="picture-view" aria-label="이미지 크게 보기" ref={dialog}
      onClose={(e) => { e.stopPropagation(); close(e.currentTarget.returnValue === 'format') }}
      {...backdrop}
      onKeyDown={(e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return
        if (e.key === '+' || e.key === '=') step(1.25)
        if (e.key === '-') step(.8)
        if (e.key === '0') setZoom(null)
      }}>
      <header>
        <strong title={label}>{label}</strong>
        <span>{size.width} × {size.height}</span>
        <button className="quiet" aria-label="축소" onClick={() => step(.8)}><Glyph name="minus" size={14} /></button>
        <button className="quiet" title="원본 크기" aria-label={`현재 ${Math.round(scale * 100)}%, 원본 크기로 보기`} onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
        <button className="quiet" aria-label="확대" onClick={() => step(1.25)}><Glyph name="plus" size={14} /></button>
        <button className="quiet" onClick={() => setZoom(null)}>맞춤</button>
        {extension ? <a className="quiet" href={src} download={filename}>저장</a>
          : <a className="quiet" href={src} target="_blank" rel="noreferrer">원본 열기</a>}
        <button className="quiet" aria-label="닫기" title="닫기 (Esc)" onClick={() => dialog.current?.close()}><Glyph name="close" size={14} /></button>
      </header>
      <div className="picture-canvas" ref={canvas} role="region" aria-label="이미지 보기 영역" tabIndex={scale > fit ? 0 : -1}>
        <img alt={label} src={src} referrerPolicy="no-referrer" style={{ width: size.width * scale, height: 'auto' }}
          onLoad={({ currentTarget: image }) => {
            // 축소본을 읽은 뒤 같은 경로의 원본이 다른 크기로 교체될 수 있다.
            const { naturalWidth: width, naturalHeight: height } = image
            if (width && height && (width !== size.width || height !== size.height)) setSize({ width, height })
          }}
          onError={() => dialog.current?.close('format')}
          onClick={() => setZoom(zoom === null ? (fit === 1 ? 2 : 1) : null)} />
      </div>
    </dialog>, document.body)
}

function Preview({ source, session, alt, result, fallbacks }: { source: Source; session: string; alt?: string; result?: ResultRef; fallbacks?: string[] }) {
  const entryId = useContext(PictureEntry)
  const box = useRef<HTMLSpanElement>(null)
  const [response, setResponse] = useState<PreviewReply | null>(null)
  const [size, setSize] = useState<Size | null>(null)
  const [viewer, setViewer] = useState('')
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const requesting = useRef(false)
  const returnFocus = useRef<HTMLButtonElement | null>(null)
  const [near, setNear] = useState(false)
  const height = useRef(0)
  const remote = source.type === 'remote'
  const label = alt || (remote ? '이미지' : source.name)
  const ref = source.ref
  const resolved = useRef(ref)
  // 경로 배열을 새로 전달하는 대화 갱신 때문에 같은 축소본을 다시 읽지 않는다.
  const alternatives = source.type === 'local' && fallbacks?.length ? JSON.stringify(fallbacks) : undefined

  // 인라인 데이터는 수 MB일 수 있어 React 키로 쓰지 않는다. 같은 자리의 그림이 바뀌면 이전 디코딩 상태를 지운다.
  useLayoutEffect(() => {
    if (source.type !== 'inline' || resolved.current === ref) return
    resolved.current = ref
    setViewer('')
    setError('')
    setSize(null)
    setResponse(null)
  }, [ref, source.type])

  useEffect(() => {
    if (source.type !== 'local' || !session) return
    const target = box.current!
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && box.current?.querySelector('.picture-card')) {
        // 원본과 축소본은 놓되 차지한 높이는 유지해야 위로 읽던 지점이 밀리지 않는다.
        height.current = box.current.offsetHeight || height.current
      }
      setNear(entry.isIntersecting)
    }, { root: target.closest('.thread, .subagent-panel-body'), rootMargin: '520px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [ref, session, source.type])

  const visible = near || !!viewer || opening
  useEffect(() => {
    if (source.type !== 'local' || !session) return
    if (!visible) { setResponse(null); setSize(null); return }
    let cancelled = false
    const load = async () => {
      const read = (path: string) =>
        window.wwg.picture(session, path, 'thumbnail', entryId).catch(() => ({ problem: 'missing' as const }))
      const loaded = await localPreview(ref, alternatives ? JSON.parse(alternatives) : undefined, read, () => cancelled)
      if (!cancelled) {
        resolved.current = loaded.ref
        setResponse(loaded.reply)
      }
    }
    // 빠르게 지나간 기록은 디스크에서 읽기 전에 취소한다.
    const timer = setTimeout(() => void load(), 40)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [ref, source.type, session, entryId, visible, alternatives])

  const src = source.type === 'inline' && !response ? ref : response && 'data' in response ? response.data : null
  const problem = response && 'problem' in response ? response.problem : null
  useLayoutEffect(() => {
    const trigger = returnFocus.current
    if (!trigger || opening || (src && !size)) return
    returnFocus.current = null
    // 읽는 동안 다른 입력란으로 이동했다면 그곳의 초점을 유지한다.
    if (document.activeElement !== document.body && document.activeElement !== trigger) return
    const target = box.current?.querySelector<HTMLElement>('button:enabled') ??
      box.current?.querySelector<HTMLElement>('.picture-info')
    target?.focus({ preventScroll:true })
  }, [opening, src, size, error, problem])
  const fullSize = response && 'data' in response ? response.originalSize : undefined
  const original = fullSize ? async () => {
    const reply = await window.wwg.picture(session, resolved.current, undefined, entryId)
    if ('problem' in reply) throw new Error(messages[reply.problem])
    return reply.data
  } : undefined
  const show = async () => {
    if (!src || !size || requesting.current) return
    setError('')
    if (!original) { setViewer(src); return }
    requesting.current = true
    setOpening(true)
    try { setViewer(await original()) }
    catch (err) { setError(err instanceof Error ? err.message : '원본을 불러오지 못했습니다. 다시 시도하세요.') }
    finally { requesting.current = false; setOpening(false) }
  }
  const retry = async (button: HTMLButtonElement) => {
    if (requesting.current) return
    requesting.current = true
    returnFocus.current = document.activeElement === button ? button : null
    setSize(null)
    setError('')
    setResponse(null)
    setOpening(true)
    try {
      // 외부 경로 확인은 사용자 동작에만 연결하고, 화면 갱신·스크롤로 반복하지 않는다.
      if (!remote) {
        setResponse(await window.wwg.picture(session, resolved.current, true, entryId))
        return
      }
      const result = await window.wwg.importPicture(ref, 'view')
      if ('data' in result) setResponse(result)
      else if (result.problem !== 'cancelled') setError(imageMessage(result.problem))
    } catch {
      if (remote) setError(imageMessage('imageNetwork'))
      else setResponse({ problem: 'missing' })
    } finally { requesting.current = false; setOpening(false) }
  }
  if (remote && ref.startsWith('http:')) return <a href={ref} target="_blank" rel="noreferrer">{label}</a>
  return <span className="picture" ref={box} style={!problem && height.current && (!src || !size) ? { minHeight: height.current } : undefined}>
    {src ? <>
      <button type="button" className="picture-card" onClick={() => void show()} aria-haspopup="dialog"
        aria-disabled={opening || !size} aria-busy={opening || !size} aria-label={label + ' 크게 보기'}>
        <img src={src} alt={label} draggable
          title="클릭해 확대 · 대화창으로 끌어 놓아 첨부"
          onDragStart={(e) => startPictureDrag(e.dataTransfer, src, label, result, original)}
          onDragEnd={endPictureDrag} loading={source.type === 'local' ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer"
          onLoad={({ currentTarget }) => setSize(fullSize ?? { width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })}
          onError={() => setResponse({ problem: 'format' })} />
        <span className="picture-caption"><Glyph name="photo" size={15} />
          <strong title={label}>{label}</strong>
          {response && 'data' in response && response.archived && <span>DeepSeek 사본</span>}
          {opening ? <span role="status">원본 여는 중…</span> : size && <span>{size.width} × {size.height}</span>}
          <Glyph name="expand" size={15} />
        </span>
      </button>
      {remote && <a className="picture-origin" href={ref} target="_blank" rel="noreferrer">브라우저에서 원본 열기</a>}
      {error && <span className="picture-info" role="alert">{error}</span>}
      {viewer && size && <Viewer src={viewer} label={label} size={size} close={failed => {
        setViewer('')
        if (failed) setError('원본을 표시할 수 없습니다. 파일을 확인하고 다시 시도하세요.')
      }} />}
    </> : <span className="picture-info" tabIndex={-1}>
      <Glyph name="photo" />
      {remote ? <a href={ref} target="_blank" rel="noreferrer">{label}</a> : <strong title={source.type === 'local' ? resolved.current : label}>{label}</strong>}
      <span role={error ? 'alert' : 'status'}>{error || (problem ? messages[problem] : remote ? opening ? '이미지 다운로드 중…' : source.host : '이미지 불러오는 중…')}</span>
      {(remote || problem === 'outside' || problem === 'missing') &&
        <button type="button" className="button" disabled={opening} onClick={e => void retry(e.currentTarget)}>{error || (problem && problem !== 'outside') ? '다시 시도' : '이미지 보기'}</button>}
      {remote && (error || problem) && <a href={ref} target="_blank" rel="noreferrer">브라우저에서 열기</a>}
    </span>}
  </span>
}

export function Picture({ src, alt, result, fallbacks }: { src: string; alt?: string; result?: ResultRef; fallbacks?: string[] }) {
  const session = useContext(PictureSession)
  const source = pictureSource(src)
  if (!source) return <span className="picture-info">{alt || '이미지'} · {messages.format}</span>
  if (source.type === 'local' && !session) return <span className="picture-info">{alt || source.name} · 대화에서 열 수 있는 이미지입니다.</span>
  return <Preview key={source.type === 'inline' ? 'inline' : JSON.stringify([session, source.ref])} session={session} source={source} alt={alt} result={result} fallbacks={fallbacks} />
}
