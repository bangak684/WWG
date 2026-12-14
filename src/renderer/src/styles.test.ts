/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { contrast, THEMES, tokensOf } from '../../shared/themes'

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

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
