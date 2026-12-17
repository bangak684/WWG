import { useEffect, useState } from 'react'
import { IMAGE_TYPES, MAX_IMAGE_BYTES, IMAGE_LIMIT, imageProblem } from '../../shared/attachments'
import { FILE_LIMIT } from '../../shared/desk'
import type { Draft } from './chatLogic'
import { Glyph } from './Mark'

type DraftFile = NonNullable<Draft['files']>[number]
const kinds: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
export function mediaOf(file: Pick<File, 'name' | 'type'>) {
  const t = file.type.toLowerCase()
  if (t === 'image/jpg') return 'image/jpeg'
  if (t && t !== 'application/octet-stream') return t
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase()
  return ext && Object.hasOwn(kinds, ext) ? kinds[ext] : t
}

// 한 번의 드롭은 모두 확인한 뒤 반영한다. 잘못된 파일이 섞여도 기존 초안은 보존한다.
export function attachmentProblem(files: File[], target: 'image' | 'chat' | 'remote', count: number) {
  if (target === 'image') {
    if (files.length !== 1 || count) return count ? '기존 참고 이미지를 뺀 뒤 한 장을 놓으세요.' : '참고 이미지는 한 장만 선택하세요.'
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(mediaOf(files[0]))) return 'PNG, JPG 또는 WebP 참고 이미지 한 장만 첨부하세요.'
  }
  if (target !== 'chat') {
    if (count + files.length > 6) return '한 번에 6개까지 첨부할 수 있습니다.'
    for (const f of files) {
      if (IMAGE_TYPES.includes(mediaOf(f))) {
        if (f.size > MAX_IMAGE_BYTES) return '이미지는 한 장에 ' + IMAGE_LIMIT + '까지 첨부할 수 있습니다.'
      } else if (f.size > FILE_LIMIT) return '이미지 외 파일은 한 개에 8MB까지 첨부할 수 있습니다.'
    }
    if (files.some(f => !f.size && mediaOf(f).startsWith('image/'))) return '빈 이미지는 붙일 수 없습니다.'
    return null
  }
  for (const file of files) {
    const type = mediaOf(file)
    if (!type.startsWith('image/')) continue
    const issue = imageProblem({ type, size: file.size }, count++)
    if (issue) return issue
  }
  return null
}

export async function checkPicture(file: File) {
  const type = mediaOf(file)
  if (!IMAGE_TYPES.includes(type)) return
  const image = new Image()
  const url = URL.createObjectURL(file)
  try {
    image.src = url
    await image.decode()
    if (!image.naturalWidth || !image.naturalHeight) throw new Error()
  } catch { throw new Error('이미지를 열 수 없습니다. 파일 형식을 확인하세요.') }
  finally { URL.revokeObjectURL(url) }
}

// 초안은 File로 유지한다. 미리보기를 위해 수십 MB의 base64 문자열을 만들지 않는다.
export function UploadThumb({ file }: { file: File }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  return src ? <img className="draft-picture" src={src} alt={file.name} draggable={false} /> : null
}

export function ReferenceThumb({ file }: { file: DraftFile }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    if (file.fromJob) {
      let live = true
      void window.wwg.deskPicture(file.fromJob, file.id).then(data => { if (live) setSrc(data) }, () => {})
      return () => { live = false }
    }
  }, [file])
  if (file.upload && IMAGE_TYPES.includes(mediaOf(file.upload))) return <UploadThumb file={file.upload} />
  if (!src) return <Glyph name="file" size={13} />
  return <img className="draft-picture" src={src} alt={file.name} draggable={false} />
}
