import { expect, test } from 'vitest'
import { isModelSettings, modelLabel } from './models'

test('모델 설정은 사용 CLI별로 끈 모델 값의 목록만 받는다', () => {
  expect(isModelSettings({ hidden: {} })).toBe(true)
  expect(isModelSettings({ hidden: { 'claude:login': ['opus[1m]'], opencode: ['openai/gpt'] } })).toBe(true)
  for (const bad of [null, {}, [], { hidden: null }, { hidden: [] }, { hidden: new Date() }]) expect(isModelSettings(bad)).toBe(false)
  for (const bad of [null, 'a', [false], [1], [''], ['a\nb'], ['x'.repeat(513)], Array(1001).fill('a'), Array(1)]) {
    expect(isModelSettings({ hidden: { codex: bad } })).toBe(false)
  }
})

test('DeepSeek 모델 식별자는 화면에서만 읽기 좋게 표시하고 일반 모델과 형식이 다른 값은 보존한다',()=>{
  expect(modelLabel('["deepseek","deepseek-chat"]')).toBe('deepseek / deepseek-chat')
  for(const other of ['gpt-5.4','opus[1m]','[test]','["x",3]','["", "m"]','["a","b","c"]',null,undefined])
    expect(modelLabel(other)).toBe(other)
})
