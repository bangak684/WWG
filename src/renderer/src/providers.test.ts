import { expect, test } from 'vitest'
import { toInput } from './Providers'

const base = { name: 'OpenRouter', kind: 'custom' as const, values: { baseUrl: ' https://openrouter.ai/api ', region: 'us-east-1', model: '' }, secret: '', clearSecret: false, hadSecret: true }

test('저장 요청에는 그 종류의 칸만, 빈 키 칸은 빼고 보낸다', () => {
  expect(toInput({ ...base, id: 'p-1' })).toEqual({ id: 'p-1', name: 'OpenRouter', kind: 'custom', baseUrl: 'https://openrouter.ai/api' })
})

test('새 키는 보내고, 지우기를 고르면 null을 보낸다', () => {
  expect(toInput({ ...base, secret: 'sk-or-1' }).secret).toBe('sk-or-1')
  expect(toInput({ ...base, clearSecret: true }).secret).toBeNull()
})
