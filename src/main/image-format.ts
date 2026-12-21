import sharp from 'sharp'
import { DSH_INLINE_BYTES, MAX_IMAGE_BYTES, type ImageInput } from '../shared/attachments'
import type { ImageImport } from '../shared/image-import'

export function needsDshCopy(image: ImageInput) {
  return Buffer.byteLength(image.data, 'base64') > DSH_INLINE_BYTES
}

// 하네스도 저장 시 한 프레임을 최대 4MP로 정규화한다. 원본과 미리보기는 건드리지 않는다.
export async function dshImages(images: ImageInput[]): Promise<ImageInput[]> {
  const result: ImageInput[] = []
  // 여러 장의 디코딩 버퍼를 동시에 올리지 않는다.
  for (const image of images) {
    if (needsDshCopy(image)) {
      result.push(await dshCopy(image))
      continue
    }
    // 일부 PNG는 브라우저에서 미리 보이더라도 하네스의 디코더가 거절한다.
    // 전송이 확정되기 전에 같은 방식으로 한 프레임을 검사해 초안과 세션을 유지한다.
    const bytes = Buffer.from(image.data, 'base64')
    if (signature(bytes) !== image.mediaType) throw new Error('이미지 파일 형식을 확인하세요.')
    try { await sharp(bytes, { limitInputPixels: 64_000_000, pages: 1 }).resize(1, 1).raw().toBuffer() }
    catch (error) {
      if (error instanceof Error && error.message.includes('pixel limit')) throw new Error('이미지를 6,400만 화소 이하로 줄여 주세요.')
      throw new Error('DeepSeek에서 이미지를 읽을 수 없습니다. 손상된 파일인지 확인하거나 PNG 또는 JPEG로 다시 저장해 주세요.')
    }
    result.push(image)
  }
  return result
}

async function dshCopy(image: ImageInput): Promise<ImageInput> {
  const bytes = Buffer.from(image.data, 'base64')
  if (signature(bytes) !== image.mediaType) throw new Error('이미지 파일 형식을 확인하세요.')
  try {
    const source = sharp(bytes, { limitInputPixels: 64_000_000, pages: 1 })
    const { width, height } = await source.metadata()
    const long = Math.max(width, height)
    const edge = Math.floor(long * Math.min(1, 2048 / Math.sqrt(width * height), 8192 / long))
    for (const [size, quality] of [[edge, 92], [Math.min(edge, 1800), 84], [Math.min(edge, 1024), 80]]) {
      const data = await source.clone().autoOrient()
        .resize(size, size, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality }).toBuffer()
      if (data.length <= DSH_INLINE_BYTES) return { mediaType: 'image/webp', data: data.toString('base64') }
    }
  } catch {
    throw new Error('DeepSeek 전송용 이미지를 만들 수 없습니다. 파일이 손상됐거나 해상도가 너무 높습니다.')
  }
  throw new Error('DeepSeek에 보낼 이미지 용량을 줄이지 못했습니다.')
}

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
