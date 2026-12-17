import { expect, test } from 'vitest'
import { isModelSettings } from './models'

test('모델 설정은 사용 CLI별로 끈 모델 값의 목록만 받는다', () => {
  expect(isModelSettings({ hidden: {} })).toBe(true)
  expect(isModelSettings({ hidden: { 'claude:login': ['opus[1m]'], opencode: ['openai/gpt'] } })).toBe(true)
  for (const bad of [null, {}, [], { hidden: null }, { hidden: [] }, { hidden: new Date() }]) expect(isModelSettings(bad)).toBe(false)
  for (const bad of [null, 'a', [false], [1], [''], ['a\nb'], ['x'.repeat(513)], Array(1001).fill('a'), Array(1)]) {
    expect(isModelSettings({ hidden: { codex: bad } })).toBe(false)
  }
})
