import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createRuleStore } from './allow-rules'

const bash = { toolName: 'Bash', ruleContent: 'npm test:*' }

test('폴더와 에이전트마다 따로 저장하고 같은 규칙은 한 번만 둔다', () => {
  const store = createRuleStore(undefined, () => 5)
  const list = store.add('claude', '/a', [bash, bash, { toolName: 'Read', ruleContent: null }])
  expect(list.map((r) => [r.toolName, r.ruleContent, r.createdAt])).toEqual([['Bash', 'npm test:*', 5], ['Read', null, 5]])
  expect(store.add('claude', '/a', [bash])).toHaveLength(2)
  expect(store.list('claude', '/b')).toEqual([])
  expect(store.list('omp', '/a')).toEqual([])
  expect(store.add('omp', '/a', [bash])).toHaveLength(1)
})

test('지우면 그 규칙만 빠지고 모르는 id는 null이다', () => {
  const store = createRuleStore()
  const [first] = store.add('claude', '/a', [bash, { toolName: 'Read', ruleContent: null }])
  expect(store.remove(first.id)).toEqual(first)
  expect(store.list('claude', '/a').map((r) => r.toolName)).toEqual(['Read'])
  expect(store.remove('없음')).toBeNull()
})

test('파일에 저장하고 다시 읽는다. 틀린 항목과 틀린 파일은 버린다', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'wwg-rules-')), 'sub', 'allow-rules.json')
  const first = createRuleStore(file)
  first.add('claude', '/a', [bash])
  expect(createRuleStore(file).list('claude', '/a')).toEqual(first.list('claude', '/a'))

  const saved = JSON.parse(readFileSync(file, 'utf8')) as { rules: unknown[] }
  writeFileSync(file, JSON.stringify({ rules: [...saved.rules, { id: 'x', agent: 'claude', dir: '/a', toolName: 'Bash' }, null] }))
  expect(createRuleStore(file).list('claude', '/a')).toHaveLength(1)

  writeFileSync(file, '{ 깨진 파일')
  expect(createRuleStore(file).list('claude', '/a')).toEqual([])
})
