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

function Viewer({ src, label, size, close }: { src: string; label: string; size: Size; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const backdrop = useBackdropClose()
  const canvas = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState<number | null>(null)
  const [fit, setFit] = useState(1)
  const scale = zoom ?? fit
  useLayoutEffect(() => {
    dialog.current?.showModal()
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
      onClose={(e) => { e.stopPropagation(); close() }}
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
        <button className="quiet" title="원본 크기" onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
        <button className="quiet" aria-label="확대" onClick={() => step(1.25)}><Glyph name="plus" size={14} /></button>
        <button className="quiet" onClick={() => setZoom(null)}>맞춤</button>
        {extension ? <a className="quiet" href={src} download={filename}>저장</a>
          : <a className="quiet" href={src} target="_blank" rel="noreferrer">원본 열기</a>}
        <button className="quiet" aria-label="닫기" title="닫기 (Esc)" onClick={() => dialog.current?.close()}><Glyph name="close" size={14} /></button>
      </header>
      <div className="picture-canvas" ref={canvas}>
        <img alt={label} src={src} referrerPolicy="no-referrer" style={{ width: size.width * scale, height: size.height * scale }}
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
  const [attempt, setAttempt] = useState(0)
  const [near, setNear] = useState(false)
  const height = useRef(0)
  const remote = source.type === 'remote'
  const label = alt || (remote ? '이미지' : source.name)
  const ref = source.ref
  const resolved = useRef(ref)

  useEffect(() => {
    if (source.type !== 'local' || !session || attempt > 0) return
    const target = box.current!
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && box.current?.querySelector('.picture-card')) {
        // 원본과 축소본은 놓되 차지한 높이는 유지해야 위로 읽던 지점이 밀리지 않는다.
        height.current = box.current.offsetHeight || height.current
      }
      setNear(entry.isIntersecting)
    }, { root: target.closest('.thread'), rootMargin: '520px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [ref, session, source.type, attempt])

  const visible = near || !!viewer || opening || attempt > 0
  useEffect(() => {
    if (source.type !== 'local' || !session) return
    if (!visible) { setResponse(null); setSize(null); return }
    let cancelled = false
    const load = async () => {
      const read = (path: string, mode: true | 'thumbnail') =>
        window.wwg.picture(session, path, mode, entryId).catch(() => ({ problem: 'missing' as const }))
      const loaded = attempt > 0
        ? { ref: resolved.current, reply: await read(resolved.current, true) }
        : await localPreview(ref, fallbacks, path => read(path, 'thumbnail'), () => cancelled)
      if (!cancelled) {
        resolved.current = loaded.ref
        setResponse(loaded.reply)
      }
    }
    // 빠르게 지나간 기록은 디스크에서 읽기 전에 취소한다.
    const timer = setTimeout(() => void load(), attempt ? 0 : 40)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [ref, source.type, session, entryId, attempt, visible, fallbacks])

  const src = source.type === 'inline' && !response ? ref : response && 'data' in response ? response.data : null
  const problem = response && 'problem' in response ? response.problem : null
  const fullSize = response && 'data' in response ? response.originalSize : undefined
  const original = fullSize ? async () => {
    const reply = await window.wwg.picture(session, resolved.current, undefined, entryId)
    if ('problem' in reply) throw new Error(messages[reply.problem])
    return reply.data
  } : undefined
  const show = async () => {
    if (!src || !size || opening) return
    setError('')
    if (!original) { setViewer(src); return }
    setOpening(true)
    try { setViewer(await original()) }
    catch (err) { setError(err instanceof Error ? err.message : '원본을 불러오지 못했습니다. 다시 시도하세요.') }
    finally { setOpening(false) }
  }
  const retry = async () => {
    if (opening) return
    setSize(null)
    setError('')
    setResponse(null)
    if (!remote) { setAttempt((n) => n + 1); return }
    setOpening(true)
    try {
      const result = await window.wwg.importPicture(ref, 'view')
      if ('data' in result) setResponse(result)
      else if (result.problem !== 'cancelled') setError(imageMessage(result.problem))
    } catch { setError(imageMessage('imageNetwork')) }
    finally { setOpening(false) }
  }
  if (remote && ref.startsWith('http:')) return <a href={ref} target="_blank" rel="noreferrer">{label}</a>
  return <span className="picture" ref={box} style={!problem && height.current && (!src || !size) ? { minHeight: height.current } : undefined}>
    {src ? <>
      <button className="picture-card" onClick={() => void show()} aria-busy={opening} aria-label={label + ' 크게 보기'}>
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
      {viewer && size && <Viewer src={viewer} label={label} size={size} close={() => setViewer('')} />}
    </> : <span className="picture-info">
      <Glyph name="photo" />
      {remote ? <a href={ref} target="_blank" rel="noreferrer">{label}</a> : <strong title={resolved.current}>{label}</strong>}
      <span role={error ? 'alert' : 'status'}>{error || (problem ? messages[problem] : remote ? opening ? '이미지 다운로드 중…' : source.host : '이미지 불러오는 중…')}</span>
      {(remote || problem === 'outside' || problem === 'missing') &&
        <button type="button" className="button" disabled={opening} onClick={() => void retry()}>{error || (problem && problem !== 'outside') ? '다시 시도' : '이미지 보기'}</button>}
      {remote && (error || problem) && <a href={ref} target="_blank" rel="noreferrer">브라우저에서 열기</a>}
    </span>}
  </span>
}

export function Picture({ src, alt, result, fallbacks }: { src: string; alt?: string; result?: ResultRef; fallbacks?: string[] }) {
  const session = useContext(PictureSession)
  const source = pictureSource(src)
  if (!source) return <span className="picture-info">{alt || '이미지'} · {messages.format}</span>
  return <Preview key={source.type === 'inline' ? 'inline' : session + source.ref} session={session} source={source} alt={alt} result={result} fallbacks={fallbacks} />
}
