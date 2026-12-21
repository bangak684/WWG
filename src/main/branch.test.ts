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

test('대화 본문만 복원하는 CLI에서도 네이티브 팀 카드 위치를 보존하고 도구 입출력은 남기지 않는다', () => {
  const decisionId = 'f01d6aa7ffe333ab'
  const history = textHistory([
    { id:'u1',kind:'user',text:'자료 비교' },
    { id:'t1',kind:'tool',name:'팀 배정',decisionId,input:{ hidden:'기밀' },result:'내부 응답' },
    { id:'a1',kind:'assistant',text:'결론' },
  ])
  expect(history.lines.map(e => e.id)).toEqual(['u1','t1','a1'])
  expect(history.lines[1]).toMatchObject({ kind:'assistant',decisionId })
  for (const s of ['기밀','내부 응답']) expect(JSON.stringify(history)).not.toContain(s)
  expect(contextOf(history.lines)).not.toContain(decisionId)
})
