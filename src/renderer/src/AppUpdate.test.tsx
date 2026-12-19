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
  expect(settings(available)).not.toContain('disabled')
  expect(settings({ ...available, phase: 'downloading' })).toMatch(/button-primary" disabled/)
  const ready: AppUpdate = { ...available, phase: 'ready', issue: '작업 중입니다.' }
  expect(shortcut(ready)).toContain('다시 시작하여 적용')
  expect(settings(ready)).toContain('다시 시작하여 적용')
  expect(settings(ready)).toContain('작업 중입니다.')
  expect(settings({ phase: 'error' })).toContain('다시 확인')
})
