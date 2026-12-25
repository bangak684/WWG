import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { AgentSettings } from '../../shared/agents'
import type { CliInstallation } from '../../shared/cli'
import { allClis, cliList, CliSelection } from './CliSelection'
import { quickActions } from './quickActions'

const rows: AgentSettings[] = [
  { id: 'claude', name: 'Claude', command: 'claude', args: [], preset: true, installed: false, enabled: false },
  { id: 'codex', name: 'Codex', command: 'npx', args: [], preset: true, installed: true, enabled: true },
  { id: 'deepseek', name: 'DeepSeek Harness', command: 'dsh', args: ['acp'], preset: true, installed: true, enabled: false },
  { id: 'local', name: '내 하네스', command: 'local', args: [], preset: false, installed: true, enabled: true },
]
const installed: CliInstallation[] = rows.map(({ id }) => ({
  id, path: '/cli/' + id, source: '직접 관리', update: id !== 'local', busy: id === 'codex', uninstall: false,
}))
const ids = rows.map(row => row.id)
const display = (selected: string[]) => renderToStaticMarkup(<CliSelection
  list={cliList(rows, installed, allClis, selected)} filter={allClis} pending={false}
  onSelect={vi.fn()} onFilter={vi.fn()} onEnable={vi.fn()} manage={vi.fn()} />)

test('하네스 검색은 명령과 경로, 정규화된 이름을 찾고 화면 밖 선택은 제외한다', () => {
  for (const query of ['DSH', ' harness ', '/cli/deepseek']) {
    const list = cliList(rows, installed, { ...allClis, query }, ids)
    expect(list.chosen.map(row => row.cli.id)).toEqual(['deepseek'])
  }
  const list = cliList(rows, installed, { ...allClis, query: '내 하네스'.normalize('NFD') }, ids)
  expect(list.chosen.map(row => row.cli.id)).toEqual(['local'])
  expect(quickActions('하네스 관리')[0][0]).toBe('providers')
})

test('미설치 항목과 작업 중, 직접 관리하는 항목의 일괄 작업 범위를 구분한다', () => {
  const list = cliList(rows, installed, allClis, ids)
  expect(list.chosen.map(row => row.cli.id)).toEqual(['codex', 'deepseek', 'local'])
  expect(cliList(rows, installed, { ...allClis, scope: 'missing' }, ids).chosen).toEqual([])
  expect(cliList(rows, installed, { ...allClis, scope: 'busy' }, ids)).toMatchObject({ canUpdate: false, canCheck: false })
  expect(cliList(rows, installed, { ...allClis, scope: 'disabled' }, ids)).toMatchObject({ canUpdate: true, canCheck: true })
  expect(cliList(rows, installed, { ...allClis, scope: 'enabled' }, ids)).toMatchObject({ canUpdate: false, canCheck: true })
})

test('선택한 하네스에만 일괄 관리 단추를 보여 주고 적용할 수 없는 작업을 막는다', () => {
  expect(display([])).not.toContain('선택 업데이트')
  const picked = display(['deepseek', 'local'])
  expect(picked).toContain('2개 선택')
  expect(picked).toContain('연결 확인')
  expect(picked).toContain('선택 업데이트')
  expect(picked).not.toContain('제거')
  expect(display(['codex'])).toMatch(/disabled="">켜기/)
  expect(display(['deepseek'])).toMatch(/disabled="">끄기/)
})
