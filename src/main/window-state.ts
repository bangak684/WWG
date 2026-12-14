// 창의 자리와 크기. 다음에 켤 때 그대로 연다
export type Bounds = { x: number; y: number; width: number; height: number }
export const MIN_WIDTH = 960
export const MIN_HEIGHT = 600

export function isBounds(v: unknown): v is Bounds {
  const b = v as Record<string, unknown> | null
  return typeof b === 'object' && b !== null && [b.x, b.y, b.width, b.height].every(Number.isInteger) && (b.width as number) >= MIN_WIDTH && (b.height as number) >= MIN_HEIGHT
}

// 저장해 둔 자리는 제목 줄 가운데가 지금 연결된 화면 안에 있을 때만 쓴다(화면을 떼어 낸 경우 창이 밖에 열리지 않게)
export function usable(saved: Bounds | null, areas: Bounds[]): Bounds | null {
  if (!saved) return null
  const x = saved.x + saved.width / 2
  return areas.some((a) => x >= a.x && x < a.x + a.width && saved.y >= a.y && saved.y < a.y + a.height) ? saved : null
}
