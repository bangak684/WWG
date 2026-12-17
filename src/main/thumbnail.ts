import sharp from 'sharp'
import { PREVIEW_LIMIT, type PreviewReply } from '../shared/pictures'

// 미리보기는 한 번에 두 장까지만 원본을 읽는다. 보이지 않는 대화의 이진 데이터는 대기열에 넣지 않는다.
export function limitedReads(limit: number) {
  let running = 0
  const pending: (() => void)[] = []
  return async <T>(read: () => Promise<T>) => {
    if (running < limit) running++
    else await new Promise<void>((resolve) => pending.push(resolve))
    try { return await read() }
    finally {
      const next = pending.shift()
      if (next) next()
      else running--
    }
  }
}
export const previewRead = limitedReads(2)

// 메모리에서만 축소한다. 전송·확대·저장에는 원본을 별도로 요청한다.
export async function thumbnail(bytes: Buffer): Promise<PreviewReply> {
  if (bytes.byteLength > PREVIEW_LIMIT) return { problem: 'large' }
  try {
    const image = sharp(bytes, { limitInputPixels: 64_000_000, pages: 1 })
    const info = await image.metadata()
    if (!['png', 'jpeg', 'webp', 'gif'].includes(info.format)) return { problem: 'format' }
    const { width, height } = info.autoOrient
    if (!width || !height) return { problem: 'format' }
    // 작은 파일은 애니메이션과 투명도까지 그대로 보인다.
    if (width <= 960 && height <= 720 && bytes.length <= 384 * 1024 && (info.pages ?? 1) * width * height <= 4_000_000)
      return { data: 'data:image/' + info.format + ';base64,' + bytes.toString('base64') }
    const preview = await image.autoOrient().resize({ width: 960, height: 720, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 86, effort: 2 }).toBuffer()
    return { data: 'data:image/webp;base64,' + preview.toString('base64'), originalSize: { width, height } }
  } catch (err) {
    return { problem: err instanceof Error && err.message.includes('pixel limit') ? 'pixels' : 'format' }
  }
}
