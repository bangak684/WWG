import sharp from 'sharp'
import { MAX_IMAGE_BYTES } from '../shared/attachments'
import type { ImageImport } from '../shared/image-import'

export function signature(b: Buffer): string | null {
  if (b.length < 12) return null
  if (b.readBigUInt64BE(0) === 0x89504e470d0a1a0an) return 'image/png'
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg'
  if (['GIF87a', 'GIF89a'].includes(b.toString('latin1', 0, 6))) return 'image/gif'
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

export async function importBytes(bytes: Buffer, recover = false): Promise<ImageImport> {
  if (bytes.length > MAX_IMAGE_BYTES) return { problem: 'imageLarge' }
  const mime = signature(bytes)
  const head = bytes.toString('latin1', 0, 256)
  const convertible = /^.{4}ftyp(?:avif|avis)/s.test(head) || /^(?:II\x2a\x00|MM\x00\x2a)/.test(head)
  if (!mime && !convertible)
    return { problem: /<!doctype\s+html|<html[\s>]|<head[\s>]/i.test(head) ? 'imagePage' : 'imageFormat' }
  try {
    const image = sharp(bytes, { limitInputPixels: 64_000_000, pages: 1 })
    const meta = await image.metadata()
    if (!meta.width || !meta.height || !['png', 'jpeg', 'webp', 'gif', 'heif', 'tiff'].includes(meta.format)) return { problem: 'imageFormat' }
    if (meta.width * meta.height > 64_000_000) return { problem: 'imagePixels' }
    // 브라우저가 읽지 못한 파일과 AVIF·TIFF만 호환 사본으로 변환한다.
    if (recover || !mime) {
      const png = await image.autoOrient().png().toBuffer()
      if (png.length > MAX_IMAGE_BYTES) return { problem: 'imageLarge' }
      return { data: 'data:image/png;base64,' + png.toString('base64') }
    }
    // 헤더만 남은 손상된 응답도 성공으로 표시하지 않는다.
    await image.resize(1, 1).raw().toBuffer()
    return { data: 'data:' + mime + ';base64,' + bytes.toString('base64') }
  } catch (err) {
    return { problem: err instanceof Error && err.message.includes('pixel limit') ? 'imagePixels' : 'imageFormat' }
  }
}
