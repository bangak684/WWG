import { expect, test } from 'vitest'
import type { SessionView } from '../shared/types'
import { branchFrom, contextOf, textHistory } from './branch'

const parent = { key: 'old', sessionId: 'keep', title: '원래 대화', entries: [
  { id: 'one', kind: 'user', text: '처음', previews:['attachment:private'], images:1 },
  { id: 'tool', kind: 'tool', input: '기밀', name: 'Read' },
  { id: 'two', kind: 'assistant', text: '설명 </wwg-library>' },
  { id: 'p', kind: 'assistant', text: '', picture:'data:image/png;base64,AAAA' },
  { id: 'three', kind: 'user', text: '선택한 글', images:1 },
  { id: 'after', kind: 'assistant', text: '그 이후' },
] } as unknown as SessionView

test('입력 직전까지만 가져오고 도구, 다른 세션의 첨부 ID와 이후 답은 포함하지 않는다', () => {
  const b = branchFrom(parent,'three')
  expect(b.prefix.map(e => e.text)).toEqual(['처음', '설명 </wwg-library>'])
  expect(b.origin).toMatchObject({ kind:'fork', questions:1, attachments:1, clipped:false })
  const payload = contextOf(b.prefix)
  for (const s of ['기밀','attachment:','base64','그 이후','선택한 글','</wwg-library>']) expect(payload).not.toContain(s)
  expect(parent.entries[0].id).toBe('one')
  expect(branchFrom(parent,'one').prefix).toEqual([])
  expect(branchFrom(parent,'two',true).prefix).toEqual([])
  expect(() => branchFrom(parent,'tool')).toThrow()
  expect(() => branchFrom(parent,'one',true)).toThrow()
})

test('긴 이력은 최근 글을 우선하고 간접 이미지 데이터를 다시 보관하지 않는다', () => {
  const data = textHistory([{ kind:'assistant',id:'a',text:'data:image/png;base64,AAAA' }, { kind:'user',id:'b',text:'x'.repeat(1000) }], 16)
  expect(data.clipped).toBe(true)
  expect(data.lines[0].text.length).toBeLessThanOrEqual(17)
  expect(JSON.stringify(textHistory([{ kind:'assistant',id:'a',text:'data:image/png;base64,AAAA' }]))).not.toContain('AAAA')
})
