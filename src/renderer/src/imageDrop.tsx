import { useEffect, useRef, useState, type DragEvent } from 'react'
import type { DeskFile } from '../../shared/desk'
import { pictureDataUrl } from '../../shared/pictures'
import { Glyph } from './Mark'

export type ResultRef = { thread: string; job: string; file: DeskFile }
type DragPicture = { token: string; url: string; name: string; result?: ResultRef; original?: () => Promise<string> }
const marker = 'application/x-wwg-picture'
let picture: DragPicture | undefined

// 내부 드래그에는 일회성 번호만 싣는다. 외부에서 받은 파일 경로나 작업 ID를 신뢰하지 않는다.
export function startPictureDrag(dt: DataTransfer, src: string, name: string, result?: ResultRef, original?: () => Promise<string>) {
  if (!pictureDataUrl(src)) return
  picture = { token: crypto.randomUUID(), url: src, name, result, original }
  dt.clearData()
  dt.setData(marker, picture.token)
  dt.effectAllowed = 'copy'
}
export function endPictureDrag() { picture = undefined }

export function pictureFile(src: string, name = '이미지') {
  if (!pictureDataUrl(src)) throw new Error('이미지 파일을 읽을 수 없습니다.')
  const type = src.slice(5, src.indexOf(';'))
  const raw = atob(src.slice(src.indexOf(',') + 1))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  const stem = name.split(/[\\/]/).pop()?.trim().slice(0, 100) || '이미지'
  const filename = /\.(?:jpe?g|png|webp|gif)$/i.test(stem) ? stem : stem + '.' + type.slice(6).replace('jpeg', 'jpg')
  return new File([bytes], filename, { type })
}

export type Dropped = { files: File[]; result?: ResultRef; loadFile?: () => Promise<File> }
export function dropped(dt: DataTransfer, thread?: string): Dropped | null {
  if (dt.types.includes(marker)) {
    const item = picture
    endPictureDrag()
    if (!item || dt.getData(marker) !== item.token) throw new Error('이미지를 다시 끌어 놓으세요.')
    if (thread && item.result?.thread === thread) return { files: [], result: item.result }
    const load = item.original
    if (load) return { files: [], loadFile: async () => pictureFile(await load(), item.name) }
    return { files: [pictureFile(item.url, item.name)] }
  }
  const files = Array.from(dt.files)
  if (!files.length) {
    for (const item of Array.from(dt.items)) {
      const file = item.kind === 'file' ? item.getAsFile() : null
      if (file) files.push(file)
    }
  }
  if (files.length) return { files }
  // 브라우저가 이미지 원본 대신 URL만 넘기는 경우 임의로 다운로드하지 않는다.
  const uri = dt.getData('text/uri-list').split(/\r?\n/).find(s => s && !s.startsWith('#')) ?? ''
  const html = dt.getData('text/html')
  const embedded = /^\s*data:image\//i.test(uri) ? uri.trim() : /<img\b[^>]*?\bsrc\s*=\s*["'](data:image\/[^"']+)["']/i.exec(html)?.[1]
  if (embedded) return { files: [pictureFile(embedded)] }
  if (dt.types.includes('Files') || /<img\b/i.test(html) || /\.(?:jpe?g|webp|png|gif)(?:[?#]|$)/i.test(uri)) {
    throw new Error('이미지 원본이 전달되지 않았습니다. 이미지를 복사해 붙여넣거나 Finder에서 파일을 끌어 놓으세요.')
  }
  return null
}

type Destination = { title: string; hint: string; thread?: string; add: (data: Dropped) => void; error: (message: string) => void }
function couldDrop(dt: DataTransfer) {
  return dt.types.some(type => type === marker || type === 'Files' || type === 'text/uri-list' || type === 'text/html')
}
export function useImageDrop(key: string, destination: Destination | undefined) {
  const [over, setOver] = useState('')
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const reset = () => { clearTimeout(leaveTimer.current); setOver('') }
  useEffect(() => {
    const end = () => { endPictureDrag(); reset() }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') end() }
    window.addEventListener('dragend', end)
    window.addEventListener('drop', reset)
    window.addEventListener('blur', reset)
    window.addEventListener('keydown', escape)
    return () => {
      clearTimeout(leaveTimer.current)
      window.removeEventListener('dragend', end)
      window.removeEventListener('drop', reset)
      window.removeEventListener('blur', reset)
      window.removeEventListener('keydown', escape)
    }
  }, [key])
  const blocked = (target: EventTarget) => !!document.querySelector('dialog[open]') || (target instanceof Element && !!target.closest('.inline-tasks, .chat-head, .session-tabs'))
  const hover = (e: DragEvent<HTMLElement>) => {
    if (!destination || !couldDrop(e.dataTransfer) || blocked(e.target)) return
    // 일반 링크나 선택한 글의 이동은 텍스트 편집기에 맡긴다.
    const types = e.dataTransfer.types
    if (!types.some(t => t === marker || t === 'Files' || t === 'text/uri-list') && types.includes('text/plain')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    clearTimeout(leaveTimer.current)
    setOver(key)
  }
  const events = {
    onDragEnter: hover, onDragOver: hover,
    onDragLeave(e: DragEvent<HTMLElement>) {
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
      clearTimeout(leaveTimer.current)
      leaveTimer.current = setTimeout(reset, 65)
    },
    onDrop(e: DragEvent<HTMLElement>) {
      reset()
      if (!couldDrop(e.dataTransfer)) return
      if (!destination || blocked(e.target)) {
        if (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(marker)) e.preventDefault()
        return
      }
      try {
        const item = dropped(e.dataTransfer, destination.thread)
        if (!item) return
        e.preventDefault()
        e.stopPropagation()
        destination.add(item)
      } catch (error) {
        e.preventDefault()
        e.stopPropagation()
        destination.error(error instanceof Error ? error.message : '이미지를 다시 끌어 놓으세요.')
      }
    },
  }
  const overlay = destination && over === key && (
    <div className="chat-drop" role="status">
      <div><Glyph name="photo" size={30} /><strong>{destination.title}</strong><span>{destination.hint}</span></div>
    </div>
  )
  return { events, overlay }
}
