import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IMAGE_LIMIT } from '../../shared/attachments'
import type { PreviewReply } from '../../shared/pictures'
import { startPictureDrag, endPictureDrag, type ResultRef } from './imageDrop'
import { Glyph } from './Mark'
import { pictureSource, type Source } from './pictureSource'

export const PictureSession = createContext('')
const messages = {
  large: IMAGE_LIMIT + '를 초과한 이미지입니다.',
  format: '미리 볼 수 없는 이미지입니다.',
  expired: '미리보기가 만료됐습니다. 기록이 있는 세션은 다시 열어 보세요.',
  missing: '파일을 찾거나 읽을 수 없습니다.',
  outside: '프로젝트 밖의 이미지',
}
type Size = { width: number; height: number }

function Viewer({ src, label, size, close }: { src: string; label: string; size: Size; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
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
      onClick={(e) => { if (e.target === e.currentTarget) dialog.current?.close() }}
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

function Preview({ source, session, alt, result }: { source: Source; session: string; alt?: string; result?: ResultRef }) {
  const box = useRef<HTMLSpanElement>(null)
  const [response, setResponse] = useState<PreviewReply | null>(null)
  const [size, setSize] = useState<Size | null>(null)
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const remote = source.type === 'remote'
  const label = alt || (remote ? '이미지' : source.name)
  const ref = source.ref
  useEffect(() => {
    if (source.type !== 'local' || !session) return
    let cancelled = false
    const load = async () => {
      const result = await window.wwg.picture(session, ref, attempt > 0).catch(() => ({ problem: 'missing' as const }))
      if (!cancelled) setResponse(result)
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      void load()
    }, { rootMargin: '320px' })
    observer.observe(box.current!)
    return () => { cancelled = true; observer.disconnect() }
  }, [ref, source.type, session, attempt])
  const src = source.type === 'inline' && !response ? ref : response && 'data' in response ? response.data : null
  const problem = response && 'problem' in response ? response.problem : null
  const retry = () => {
    setSize(null)
    setResponse(remote ? { data: ref } : null)
    setAttempt((n) => n + 1)
  }
  if (remote && ref.startsWith('http:')) return <a href={ref} target="_blank" rel="noreferrer">{label}</a>
  return <span className="picture" ref={box}>
    {src ? <>
      <button className="picture-card" onClick={() => { if (size) setOpen(true) }} aria-label={label + ' 크게 보기'}>
        <img src={src} alt={label} draggable
          title="클릭해 확대 · 대화창으로 끌어 놓아 첨부"
          onDragStart={(e) => startPictureDrag(e.dataTransfer, src, label, result)}
          onDragEnd={endPictureDrag} loading="lazy" decoding="async" referrerPolicy="no-referrer"
          onLoad={({ currentTarget }) => setSize({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })}
          onError={() => setResponse({ problem: 'format' })} />
        <span className="picture-caption"><Glyph name="photo" size={15} />
          <strong title={label}>{label}</strong>
          {size && <span>{size.width} × {size.height}</span>}
          <Glyph name="expand" size={15} />
        </span>
      </button>
      {open && size && <Viewer src={src} label={label} size={size} close={() => setOpen(false)} />}
    </> : <span className="picture-info">
      <Glyph name="photo" />
      {remote ? <a href={ref} target="_blank" rel="noreferrer">{label}</a> : <strong title={ref}>{label}</strong>}
      <span>{problem ? messages[problem] : remote ? source.host : '이미지 불러오는 중…'}</span>
      {(remote || problem === 'outside' || problem === 'missing') &&
        <button className="button" onClick={retry}>{problem && problem !== 'outside' ? '다시 시도' : '이미지 보기'}</button>}
    </span>}
  </span>
}

export function Picture({ src, alt, result }: { src: string; alt?: string; result?: ResultRef }) {
  const session = useContext(PictureSession)
  const source = pictureSource(src)
  if (!source) return <span className="picture-info">{alt || '이미지'} · {messages.format}</span>
  return <Preview key={source.type === 'inline' ? 'inline' : session + source.ref} session={session} source={source} alt={alt} result={result} />
}
