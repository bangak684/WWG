// 메시지에 붙이는 이미지. data는 base64다
export type ImageInput = { mediaType: string; data: string }

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export const MAX_IMAGES = 5
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_BASE64 = Math.ceil(MAX_IMAGE_BYTES / 3) * 4

// 붙일 수 없는 이유. 붙일 수 있으면 null. count는 이미 붙어 있는 장수다
export function imageProblem(file: { type: string; size: number }, count: number): string | null {
  if (!IMAGE_TYPES.includes(file.type)) return 'PNG, JPEG, GIF, WebP 이미지만 붙일 수 있습니다.'
  if (file.size > MAX_IMAGE_BYTES) return '이미지는 한 장에 5MB까지 붙일 수 있습니다.'
  if (count >= MAX_IMAGES) return `이미지는 한 번에 ${MAX_IMAGES}장까지 붙일 수 있습니다.`
  return null
}

// 화면에서 온 값은 믿지 않는다
export function isImages(v: unknown): v is ImageInput[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX_IMAGES &&
    v.every((i) => typeof i === 'object' && i !== null && IMAGE_TYPES.includes(i.mediaType) && typeof i.data === 'string' && i.data.length <= MAX_BASE64 && /^[A-Za-z0-9+/]*={0,2}$/.test(i.data))
  )
}
