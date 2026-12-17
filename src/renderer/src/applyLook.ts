import { tokensOf, type Look, type Mode } from '../../shared/themes'

const system = window.matchMedia('(prefers-color-scheme: dark)')

export const isDark = (mode: Mode): boolean => mode === 'dark' || (mode === 'system' && system.matches)

// 테마의 색을 CSS 변수로 올린다. accentInk → --accent-ink
export function applyLook(look: Look): void {
  const root = document.documentElement
  const dark = isDark(look.mode)
  for (const [key, value] of Object.entries(tokensOf(look.theme, dark))) root.style.setProperty(`--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, value)
  root.style.colorScheme = dark ? 'dark' : 'light' // 스크롤 막대와 기본 입력 칸도 같은 밝기로
}

// macOS의 밝기가 바뀔 때. 구독 해제 함수를 돌려준다
export function onSystemChange(cb: () => void): () => void {
  system.addEventListener('change', cb)
  return () => system.removeEventListener('change', cb)
}
