import { expect, test } from 'vitest'
import type { LibraryItem } from './types'
import { insertSkill, librarySkills, mentionAt, mentionedSkills, skillIntro, skillMatches } from './skills'

const item = (name: string, kind: LibraryItem['kind'], summary: string, items: LibraryItem['items'] = []): LibraryItem =>
  ({ kind, name, summary, entry: 'SKILL.md', items, installedAt: 0, source: '/s' })

const library = [
  item('pdf', 'skill', 'PDF 파일을 읽고 씁니다'),
  item('superpowers', 'plugin', '개발 워크플로', [
    { name: 'brainstorming', kind: 'skill', summary: '요구사항 정리', entry: 'skills/brainstorming/SKILL.md' },
    { name: 'plan', kind: 'command', summary: '계획', entry: 'commands/plan.md' },
  ]),
]

test('라이브러리 항목을 멘션 이름 목록으로 펼친다', () => {
  expect(librarySkills(library).map((s) => s.name)).toEqual(['pdf', 'superpowers:brainstorming', 'superpowers:plan'])
  expect(librarySkills([item('empty', 'plugin', '항목 없음')])).toEqual([{ name: 'empty', kind: 'plugin', summary: '항목 없음' }])
})

test('글에 있는 멘션 중 설치된 스킬만 처음 나온 순서대로 찾는다', () => {
  const known = librarySkills(library)
  expect(mentionedSkills('$pdf 로 정리하고 $superpowers:brainstorming 를 해줘. $없는것 은 무시', known).map((s) => s.name))
    .toEqual(['pdf', 'superpowers:brainstorming'])
  expect(mentionedSkills('가격은 100$ 이고 (＄pdf)도 있다', known).map((s) => s.name)).toEqual(['pdf'])
  expect(mentionedSkills('$pdf $pdf $PDF', known).map((s) => s.name)).toEqual(['pdf'])
})

test('커서 앞의 $ 멘션을 찾아 이름을 넣는다', () => {
  expect(mentionAt('해줘 $pd', 7)).toEqual({ start: 4, query: 'pd' })
  expect(mentionAt('해줘 $', 4)).toEqual({ start: 3, query: '' })
  expect(mentionAt('a$b', 3)).toBeNull()
  expect(mentionAt('해줘 pdf', 7)).toBeNull()
  // '해줘 $pd 나머지'에서 커서가 'pd' 뒤에 있을 때
  const next = insertSkill('해줘 $pd 나머지', 6, 'pdf')
  expect(next).toEqual({ text: '해줘 $pdf 나머지', caret: 8 })
  expect(insertSkill('해줘 ', 3, 'pdf')).toEqual({ text: '해줘 $pdf ', caret: 8 })
})

test('질문으로 스킬을 걸러낸다', () => {
  const known = librarySkills(library)
  expect(skillMatches(known, 'PDF').map((s) => s.name)).toEqual(['pdf'])
  expect(skillMatches(known, 'brain').map((s) => s.name)).toEqual(['superpowers:brainstorming'])
  expect(skillMatches(known, '')).toHaveLength(3)
})

test('CLI 종류에 맞는 안내를 만든다', () => {
  const skills = mentionedSkills('$pdf', librarySkills(library))
  expect(skillIntro(skills, 'tool')).toContain('mcp__wwg__load_skill with skill "pdf"')
  expect(skillIntro(skills, 'file')).toContain('read the installed skill file')
  expect(skillIntro([], 'tool')).toBe('')
})
