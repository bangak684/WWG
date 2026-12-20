// 메시지에 붙이는 이미지. data는 base64다
export type ImageInput = { mediaType: string; data: string }

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export const MAX_IMAGES = 5
export const IMAGE_MB = 50
export const MAX_IMAGE_BYTES = IMAGE_MB * 1024 * 1024
export const IMAGE_LIMIT = IMAGE_MB + 'MB'
export const MAX_IMAGE_BASE64 = Math.ceil(MAX_IMAGE_BYTES / 3) * 4

// dsh-acp 0.3.0-rc.3의 base64 검사에서 대용량 문자열이 V8 정규식 스택을 넘는다.
export const DSH_INLINE_BYTES = 2 * 1024 * 1024

// 붙일 수 없는 이유. 붙일 수 있으면 null. count는 이미 붙어 있는 장수다
export function imageProblem(file: { type: string; size: number }, count: number): string | null {
  if (!file.size) return '빈 이미지는 붙일 수 없습니다.'
  if (!IMAGE_TYPES.includes(file.type)) return 'PNG, JPEG, GIF, WebP 이미지만 붙일 수 있습니다.'
  if (file.size > MAX_IMAGE_BYTES) return '이미지는 한 장에 ' + IMAGE_LIMIT + '까지 붙일 수 있습니다.'
  if (count >= MAX_IMAGES) return `이미지는 한 번에 ${MAX_IMAGES}장까지 붙일 수 있습니다.`
  return null
}

// 화면에서 온 값은 믿지 않는다
export function validImageBase64(data: string) {
  if (!data || data.length > MAX_IMAGE_BASE64 || data.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return false
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  const chars = data.length - padding
  return chars % 4 !== 1 && (!padding || data.length % 4 === 0) && Math.floor(chars * 3 / 4) <= MAX_IMAGE_BYTES
}

export function isImages(v: unknown): v is ImageInput[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX_IMAGES &&
    v.every((i) => typeof i === 'object' && i !== null && IMAGE_TYPES.includes(i.mediaType) && typeof i.data === 'string' && validImageBase64(i.data))
  )
}
