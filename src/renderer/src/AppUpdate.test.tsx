import { expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AppUpdate } from '../../shared/app-update'
import { AppUpdateSettings, UpdateShortcut } from './AppUpdate'

const settings = (state: AppUpdate) => renderToStaticMarkup(<AppUpdateSettings state={state} run={vi.fn()} />)
const shortcut = (state: AppUpdate) => renderToStaticMarkup(<UpdateShortcut state={state} onOpen={vi.fn()} />)

test('최신 버전일 때 설치는 비활성화하고 수동 확인은 남긴다', () => {
  expect(shortcut({ phase: 'current' })).toBe('')
  const html = settings({ phase: 'current' })
  expect(html).toContain('최신 버전')
  expect(html).toMatch(/button-primary" disabled/)
  expect(html).toContain('업데이트 확인')
})

test('새 릴리스, 다운로드와 재시작 상태가 두 화면에 반영된다', () => {
  const available: AppUpdate = { phase: 'available', version: '1.2.3', size: 138_100_000 }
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
  expect(settings({ phase: 'error' })).toContain('다시 확인')
})

test('차등 패치의 예정 용량과 절감률은 다운로드 전과 진행 중에만 안내한다', () => {
  const plan = { version: '0.0.6', size: 140_000_000, delta: { size: 14_000_000, savingsPercent: 90 } }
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
  const available = { phase: 'available', version: '0.0.6', size: 100_000_000 } as const
  const small = settings({ ...available, delta: { size: 500, savingsPercent: 99.9995 } })
  expect(small).toContain('500 B')
  expect(small).toContain('99% 초과')
  expect(settings({ ...available, delta: { size: 99_999_999, savingsPercent: 0.000001 } })).toContain('1% 미만')
})
