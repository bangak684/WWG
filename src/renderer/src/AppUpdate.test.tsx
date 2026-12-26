import { expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AppUpdate } from '../../shared/app-update'
import { AppUpdateSettings, UpdateShortcut } from './AppUpdate'

let installed = '0.2.0'
vi.mock('../../shared/version', () => ({ get WWG_VERSION() { return installed } }))

const settings = (state: AppUpdate) => renderToStaticMarkup(<AppUpdateSettings state={state} run={vi.fn()} />)
const shortcut = (state: AppUpdate) => renderToStaticMarkup(<UpdateShortcut state={state} onOpen={vi.fn()} />)

test('최신 버전일 때 설치는 비활성화하고 수동 확인은 남긴다', () => {
  expect(shortcut({ channel: 'stable', phase: 'current' })).toBe('')
  const html = settings({ channel: 'stable', phase: 'current' })
  expect(html).toContain('최신 버전')
  expect(html).toMatch(/button-primary" disabled/)
  expect(html).toContain('업데이트 확인')
})

test('테스트판에서 정규 채널로 바꾸면 같은 계열의 정규판 복귀를 안내한다', () => {
  installed = '0.2.1'
  try {
    const html = settings({ channel: 'stable', phase: 'available', version: '0.2.0', size: 1234 })
    expect(html).toContain('WWG 0.2.1 · 테스트판')
    expect(html).toContain('정규판 업데이트')
    expect(html).toContain('WWG 0.2.0 정규판')
    expect(settings({ channel: 'stable', phase: 'current' })).toContain('설치 가능한 정규판이 없습니다.')
  } finally { installed = '0.2.0' }
})

test('새 릴리스, 다운로드와 재시작 상태가 두 화면에 반영된다', () => {
  const available: AppUpdate = { channel: 'stable', phase: 'available', version: '1.2.3', size: 138_100_000 }
  expect(shortcut(available)).toContain('1.2.3')
  expect(settings(available)).toContain('138.1 MB')
  expect(settings(available)).toContain('전체 ZIP')
  expect(settings(available)).not.toContain('차등 패치')
  expect(settings(available)).not.toContain('disabled')
  expect(settings({ ...available, phase: 'downloading' })).toMatch(/button-primary" disabled/)
  const ready: AppUpdate = { ...available, phase: 'ready', issue: '작업 중입니다.' }
  expect(shortcut(ready)).toContain('다시 시작하여 적용')
  expect(settings(ready)).toContain('다시 시작하여 적용')
  expect(settings(ready)).toContain('작업 중입니다.')
  expect(settings({ channel: 'stable', phase: 'error' })).toContain('다시 확인')
})

test('차등 패치의 예정 용량과 절감률은 다운로드 전과 진행 중에만 안내한다', () => {
  const plan = { channel: 'stable' as const, version: '0.2.0', size: 140_000_000, delta: { size: 14_000_000, savingsPercent: 90 } }
  for (const phase of ['available', 'downloading'] as const) {
    const html = settings({ ...plan, phase })
    expect(html).toMatch(/차등 패치.*예정.*14.0 MB/)
    expect(html).toMatch(/전체 ZIP.*140.0 MB/)
    expect(html).toMatch(/예상 절감률.*90%/)
    expect(html).toMatch(/실패하면 전체 ZIP.*추가/)
    expect(html).not.toMatch(/progress|적용 완료|패치 성공/)
  }
  for (const phase of ['ready', 'restarting', 'error'] as const) {
    expect(settings({ ...plan, phase })).not.toMatch(/차등 패치|절감률|90%/)
  }
})

test('아주 작거나 전체 크기에 가까운 패치도 0 MB, 0% 또는 100%로 단정하지 않는다', () => {
  const available = { channel: 'stable', phase: 'available', version: '0.2.0', size: 100_000_000 } as const
  const small = settings({ ...available, delta: { size: 500, savingsPercent: 99.9995 } })
  expect(small).toContain('500 B')
  expect(small).toContain('99% 초과')
  expect(settings({ ...available, delta: { size: 99_999_999, savingsPercent: 0.000001 } })).toContain('1% 미만')
})

test('채널 선택과 실제 배포 종류를 구분하고 설치 준비 중에는 전환을 잠근다', () => {
  const state: AppUpdate = { channel: 'test', phase: 'available', version: '0.2.11', size: 1200 }
  const html = settings(state)
  expect(html).toMatch(/type="radio"[^>]+checked=""[^>]+value="test"/)
  expect(html).toContain('정규 업데이트')
  expect(html).toContain('테스트판 업데이트')
  expect(html).toContain('오류가 있을 수')
  expect(html).toContain('0.2.1, 0.2.2')
  expect(html).toContain('releases/tag/v0.2.11')
  expect(shortcut(state)).toContain('테스트 업데이트')
  expect(settings({ ...state, version: '0.11.0' })).toContain('정규판을')
  expect(settings({ ...state, phase: 'checking' })).not.toMatch(/fieldset[^>]+disabled/)
  for (const phase of ['downloading', 'ready', 'restarting', 'disabled'] as const) {
    expect(settings({ ...state, phase })).toMatch(/fieldset[^>]+disabled/)
  }
})

test('Git 빌드는 버전이 같아도 현재 커밋과 대상 커밋, 승인과 진행 단계를 구분한다', () => {
  const state: AppUpdate = { channel: 'git', phase: 'available', installedCommit: 'a'.repeat(40), commit: 'b'.repeat(40) }
  const html = settings(state)
  expect(html).toContain('Git 소스 업데이트')
  expect(html).toContain('Git aaaaaaaa')
  expect(html).toContain('stable 커밋 bbbbbbbb')
  expect(html).toContain('빌드하고 업데이트')
  expect(html).toContain('commit/' + state.commit)
  expect(html).not.toMatch(/릴리스 노트|테스트판 업데이트|전체 ZIP/)
  expect(shortcut(state)).toContain('bbbbbbbb')
  expect(settings({ ...state, phase: 'downloading', progress: '앱 서명 중' })).toContain('앱 서명 중')
  expect(settings({ ...state, phase: 'ready', version: '0.2.2' })).toContain('다시 시작하여 적용')
  expect(settings({ ...state, phase: 'current', commit: undefined })).toContain('새 커밋이 없습니다')
  expect(settings({ ...state, channel: 'stable', version: '0.2.0', commit: undefined })).toContain('같은 버전')
})
