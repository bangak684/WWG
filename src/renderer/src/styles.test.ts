/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { contrast, THEMES, tokensOf } from '../../shared/themes'

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

test('CLI와 모델 단추와 선택 행은 모든 테마에서 글자 대비 4.5를 지킨다', () => {
  const label = css.match(/\.composer-cli-text\s*\{[^}]*\}/)?.[0]
  expect(label).toContain('text-overflow: ellipsis')
  expect(label).toContain('overflow: hidden')
  expect(label).toContain('white-space: nowrap')
  for (const theme of THEMES) {
    for (const dark of [false, true]) {
      const t = tokensOf(theme.id, dark)
      for (const bg of [t.raised, t.hover, t.selected]) expect(contrast(t.ink, bg)).toBeGreaterThanOrEqual(4.5)
    }
  }
})

test('대화 머리는 제목을 끌 수 있고 폴더 복사 단추와 컨텍스트는 끌기에서 뺀다', () => {
  expect(css).toMatch(/\.chat-head\s*\{[^}]*-webkit-app-region: drag/)
  for (const selector of ['.chat-title .quiet', '.chat-context']) {
    expect(css.split('}').some((rule) => rule.includes(selector) && rule.includes('-webkit-app-region: no-drag'))).toBe(true)
  }
})

test('컨텍스트 경고와 단축키, 꺼진 예약도 모든 테마에서 글자 대비 4.5를 지킨다', () => {
  expect(css.match(/\.chat-context-high\s*\{[^}]*\}/)?.[0]).toContain('color: var(--ink)')
  expect(css.match(/(?:\bkbd|\.schedule-off)\s*\{[^}]*opacity:/g)).toBeNull()
  for (const theme of THEMES) {
    for (const dark of [false, true]) {
      const t = tokensOf(theme.id, dark)
      expect(contrast(t.ink, t.bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t.accentInk, t.accent)).toBeGreaterThanOrEqual(4.5)
      for (const bg of [t.bg, t.surface, t.raised, t.hover]) {
        expect(contrast(t.muted, bg)).toBeGreaterThanOrEqual(4.5)
      }
    }
  }
})
