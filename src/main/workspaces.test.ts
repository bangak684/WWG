import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { addWorkspace, loadWorkspaces, removeWorkspace, saveWorkspaces } from './workspaces'

const file = () => join(mkdtempSync(join(tmpdir(), 'wwg-ws-')), 'workspaces.json')

test('없는 파일과 깨진 파일은 빈 목록이다', () => {
  const f = file()
  expect(loadWorkspaces(f)).toEqual([])
  writeFileSync(f, '{깨짐')
  expect(loadWorkspaces(f)).toEqual([])
  writeFileSync(f, '{"dirs": [1, "/a", null]}')
  expect(loadWorkspaces(f)).toEqual(['/a'])
})

test('저장한 목록을 다시 읽는다', () => {
  const f = file()
  saveWorkspaces(f, ['/a', '/b'])
  expect(loadWorkspaces(f)).toEqual(['/a', '/b'])
})

test('추가는 중복을 막고 제거는 순서를 지킨다', () => {
  expect(addWorkspace(['/a'], '/a')).toEqual(['/a'])
  expect(addWorkspace(['/a'], '/b')).toEqual(['/a', '/b'])
  expect(removeWorkspace(['/a', '/b', '/c'], '/b')).toEqual(['/a', '/c'])
})
