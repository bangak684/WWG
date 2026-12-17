import { expect, test } from 'vitest'
import { contrast, DEFAULT_LOOK, isLook, THEMES, tokensOf, type Tokens } from './themes'

test('대비 계산', () => {
  expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1)
  expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 1)
})

test('모양 설정은 아는 테마와 밝기만 받는다', () => {
  expect(isLook(DEFAULT_LOOK)).toBe(true)
  expect(isLook({ theme: 'claude', mode: 'dark' })).toBe(true)
  for (const bad of [null, {}, { theme: 'neon', mode: 'dark' }, { theme: 'claude', mode: 'dim' }, { theme: 'claude' }, 'claude']) expect(isLook(bad)).toBe(false)
})

test('기본 모습 하나와 다른 프로그램의 모습을 딴 테마들이 있다', () => {
  expect(THEMES.map((t) => t.id)).toEqual(['wwg', 'claude', 'chatgpt', 'gemini', 'cursor', 'github', 'vscode'])
  expect(THEMES.some((t) => t.id === DEFAULT_LOOK.theme)).toBe(true)
})

// 글자와 표시가 모든 테마의 밝은·어두운 화면에서 읽히는지 본다(WCAG AA: 글 4.5, 표시 3)
const PAIRS: Array<[keyof Tokens, keyof Tokens, number]> = [
  ['ink', 'bg', 7], ['ink', 'surface', 7], ['ink', 'raised', 7], ['ink', 'hover', 7], ['ink', 'selected', 7], ['ink', 'accentSoft', 7],
  ['muted', 'bg', 4.5], ['muted', 'surface', 4.5], ['muted', 'raised', 4.5], ['muted', 'hover', 4.5], ['muted', 'selected', 4.5],
  ['accentInk', 'accent', 4.5], ['accent', 'bg', 4.5], ['accent', 'surface', 4.5], ['accent', 'raised', 4.5],
  ['run', 'bg', 4.5], ['run', 'surface', 4.5], ['run', 'raised', 4.5], ['err', 'bg', 4.5], ['err', 'surface', 4.5], ['err', 'raised', 4.5],
  ['wait', 'bg', 3], ['wait', 'surface', 3], ['wait', 'raised', 3], ['waitInk', 'wait', 4.5],
]

for (const theme of THEMES) {
  for (const dark of [false, true]) {
    test(`${theme.name} ${dark ? '어두운' : '밝은'} 화면의 대비`, () => {
      const t = tokensOf(theme.id, dark)
      const low = PAIRS.filter(([fg, bg, min]) => contrast(t[fg], t[bg]) < min).map(([fg, bg, min]) => `${fg}/${bg} ${contrast(t[fg], t[bg]).toFixed(2)} < ${min}`)
      expect(low).toEqual([])
    })
  }
}
