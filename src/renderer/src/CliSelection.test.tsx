import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { AgentSettings } from '../../shared/agents'
import type { CliInstallation } from '../../shared/cli'
import { allClis, cliList, CliSelection } from './CliSelection'
import { CliEvidence, CliRow } from './CliRow'
import { cliStatus, reconcileActivity, refreshCliRows } from './cliStatus'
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
test('현황은 검색 범위와 별개로 로그인·실패·작업 중을 세고 최근 확인순으로 정렬한다', () => {
  const now = Date.now()
  const snapshot: CliInstallation[] = installed.map(info => {
    if (info.id === 'deepseek') return { ...info, source: 'npm', package: '@deepseek-ai/dsh', version:'0.3.1',
      connection:{ state:'login', checkedAt:now - 100, message:'로그인 필요' } }
    if (info.id === 'local') return { ...info, connection:{ state:'failed', checkedAt:now - 400, message:'실패' } }
    if (info.id === 'codex') return { ...info, connection:{ state:'connected', checkedAt:now - 300, message:'연결됨' } }
    return info
  })
  const attention = cliList(rows, snapshot, {query:'',scope:'attention'}, ids)
  expect(attention.counts).toMatchObject({all:4, installed:3, enabled:2, busy:1, attention:2, login:1, failed:1, unchecked:0, managed:2})
  expect(attention.chosen.map(r=>r.cli.id)).toEqual(['deepseek','local'])
  for (const query of ['@DEEPSEEK-AI', '0.3.1', 'npm']) {
    const list = cliList(rows, snapshot, {query,scope:'login'}, ids)
    expect(list.counts).toEqual(attention.counts)
    expect(list.chosen.map(r=>r.cli.id)).toEqual(['deepseek'])
  }
  expect(cliList(rows, snapshot, { ...allClis, sort:'recent' }, []).visible.map(r=>r.cli.id))
    .toEqual(['deepseek','codex','local','claude'])
  expect(cliList(rows, snapshot, { ...allClis, sort:'attention' }, []).visible.map(r=>r.cli.id))
    .toEqual(['deepseek','local','codex','claude'])
})

test('공용 실행기와 Codex 본체를 구별하고 본체가 없는 경우에도 어댑터 연결 확인은 허용한다', () => {
  const snapshot: CliInstallation[] = installed.map(info => {
    if (info.id === 'codex') return { ...info, path:null, update:false, busy:false }
    if (info.id === 'local') return { ...info, path:'/cli/uvx', runner:'uvx' }
    return info
  })
  const list = cliList(rows, snapshot, {query:'',scope:'attention'}, ids)
  expect(list.counts).toMatchObject({installed:1, enabled:2, missing:1, attention:1, runner:2, managed:1})
  expect(list.chosen.map(r=>r.cli.id)).toEqual(['codex'])
  expect(list.visible[0].status.adapterOnly).toBe(true)
  expect(list.canUpdate).toBe(false)
  expect(list.canCheck).toBe(true)
  expect(cliList(rows, snapshot, {query:'',scope:'runner'}, ids).chosen.map(r=>r.cli.id)).toEqual(['codex','local'])
  expect(quickActions('사용 CLI 관리')[0][0]).toBe('providers')
})

test('본체가 없으면 실행 링크와 과거 연결 성공이 있어도 확인이나 업데이트를 허용하지 않는다', () => {
  const now = Date.now()
  const snapshot: CliInstallation[] = installed.map(info => ({
    ...info, installation: info.id === 'codex' ? 'runner' : 'missing',
    connection: { state: 'connected', auth: 'unknown', message: '모델 3개', checkedAt: now },
  }))
  const list = cliList(rows, snapshot, allClis, ids)
  expect(list.counts).toMatchObject({ installed: 0, runner: 1, managed: 0, connected: 1, authenticated: 0 })
  expect(list.selectable.map(r => r.cli.id)).toEqual(['codex'])
  expect(list.canUpdate).toBe(false)
  expect(list.canCheck).toBe(false) // 실행기 사용 중
  expect(list.visible.find(r => r.cli.id === 'deepseek')?.status.check).toBeUndefined()
})

test('실행기·인증·모델 연결의 증거를 따로 세며 버전 출처와 실패 이유를 구분한다', () => {
  const now = Date.now()
  const snapshot: CliInstallation[] = [
    { ...installed[1], installation: 'installed', version: '1.2.3', versionSource: 'cli',
      connection: { state: 'failed', auth: 'authenticated', message: '시간 초과', checkedAt: now } },
    { ...installed[2], installation: 'runner', runner: 'uvx', versionIssue: '본체 확인 불가',
      connection: { state: 'connected', auth: 'unknown', message: '모델 목록 미제공', checkedAt: now } },
    { ...installed[3], installation: 'installed', versionIssue: '시간 초과',
      connection: { state: 'connected', auth: 'login', message: '로그인 필요', checkedAt: now } },
  ]
  const list = cliList(rows, snapshot, allClis, [])
  expect(list.counts).toMatchObject({ installed: 2, runner: 1, connected: 1, authenticated: 1, login: 1, failed: 1, unverified: 1, noVersion: 1 })
  expect(list.visible.find(r => r.cli.id === 'local')?.status.check?.state).toBe('login')
  expect(cliList(rows, snapshot, { query: '', scope: 'connected' }, ids).chosen.map(r => r.cli.id)).toEqual(['deepseek'])
})

test('연결 결과는 정확히 5분 뒤, 시각 역전 또는 잘못된 값이면 즉시 화면과 정렬·필터에서 빠진다', () => {
  const now = 1_000_000
  for (const checkedAt of [now - 300_000, now + 1, NaN, Infinity]) {
    const snapshot: CliInstallation[] = installed.map(info => ({
      ...info, connection: { state: info.id === 'codex' ? 'login' : 'failed', message: '예전 결과',
        checkedAt: info.id === 'local' ? now - 299_999 : checkedAt },
    }))
    const list = cliList(rows, snapshot, { ...allClis, sort: 'recent' }, ids, now)
    expect(list.counts).toMatchObject({ unchecked: 2, attention: 1, failed: 1, login: 0 })
    expect(list.visible[0].cli.id).toBe('local')
    expect(list.visible.find(r => r.cli.id === 'codex')?.status.check).toBeUndefined()
    expect(cliList(rows, snapshot, { ...allClis, scope: 'login' }, ids, now).chosen).toEqual([])
    expect(cliList(rows, snapshot, allClis, ids, now + 1).counts.failed).toBe(checkedAt === now + 1 ? 1 : 0)
  }
})

test('프로필 변경으로 무효가 된 결과는 일괄 보고서에서 빼고 닫은 보고서는 복원하지 않는다', () => {
  const ok = { id: 'a', name: '첫째', state: 'connected' as const, message: '모델 1개' }
  const login = { id: 'b', name: '둘째', state: 'login' as const, message: '로그인 필요' }
  const current = { total: 2, results: [ok, login] }
  const idle = { total: 0, results: [] }
  const pending = { ...idle, action: 'checkSelected' as const }
  expect(reconcileActivity(current, { total: 2, results: [ok] }).results).toEqual([ok])
  expect(reconcileActivity(current, idle).results).toEqual([])
  expect(reconcileActivity(idle, current)).toBe(idle)
  expect(reconcileActivity(current, pending)).toBe(pending)
  expect(reconcileActivity(pending, current)).toBe(current)
})

test('5분 전 인증 철회는 같은 묶음에서 사라진 연결만 해제하고 다른 작업과 바뀐 결과는 보존한다', () => {
  const at = Date.now()
  const auth = { state:'connected' as const, auth:'authenticated' as const, message:'모델 1개', checkedAt:at }
  const [a,b] = installed.slice(1,3).map(item => ({ ...item, connection:auth, busy:false }))
  const snapshot = [a,b]
  const results = snapshot.map(({ id }) => ({ id, name:id, message:auth.message, state:auth.state }))
  const old = { total:2, results }
  const next = { total:2, results:[results[1]] }
  const changed = refreshCliRows(snapshot,old,next)
  expect(changed[0].connection).toBeUndefined()
  expect(changed[1]).toBe(b)
  expect(cliList(rows, changed, { ...allClis, scope:'authenticated' }, ids, at).chosen.map(r => r.cli.id)).toEqual([b.id])
  expect(refreshCliRows(changed, old, next)).toBe(changed)
  expect(refreshCliRows(snapshot, old, { ...next, total:1 })).toBe(snapshot)
  expect(refreshCliRows(snapshot, old, { ...next, results:[{...results[1],message:'다른 작업'}] })).toBe(snapshot)
  expect(refreshCliRows(snapshot, old, { ...next, action:'checkSelected' })).toBe(snapshot)
  const newer = { ...auth, message:'다시 확인한 모델' }
  expect(refreshCliRows([{ ...a, connection:newer }, b],old,{ ...next, busyIds:[a.id] })[0])
    .toMatchObject({ busy:true, connection:newer })
})

test('창 복귀 때에는 최근 관리 결과와 별개로 프로필이 바뀐 행만 해제하고 버전과 만료 처리를 유지한다', () => {
  const connection = { state:'connected' as const, auth:'authenticated' as const, message:'연결됨', checkedAt:Date.now() }
  const a = { ...installed[1], connection, version:'1.2.3', versionSource:'cli' as const }
  const b = { ...installed[2], connection }
  const previous = [a,b]
  const report = { total:0, results:[] }
  const verified = [installed[1],b]
  const changed = refreshCliRows(previous,report,report,verified)
  expect(changed[0]).toEqual({ ...a, connection:undefined })
  expect(changed[1]).toBe(b)
  expect(refreshCliRows(changed,report,report,previous)).toBe(changed)
  expect(refreshCliRows(previous,report,report,previous)).toBe(previous)
  expect(refreshCliRows(previous,report,report,[{...a,connection:{...connection,checkedAt:connection.checkedAt+1}},b]))
    .toEqual(changed)
})

test('하네스 행과 펼친 근거에서 본체·버전 출처·인증·연결을 구분한다', () => {
  const now = Date.now()
  const cli = rows[1]
  const render = (info: CliInstallation) => {
    const status = cliStatus(cli, info, now)
    return renderToStaticMarkup(<>
      <CliRow cli={cli} info={info} status={status} pending={false} activity={{ total: 0, results: [] }}
        selected={false} onSelect={vi.fn()} onToggle={vi.fn()} onEdit={vi.fn()} onFind={vi.fn()} onAccounts={vi.fn()} manage={vi.fn()} />
      <CliEvidence info={info} status={status}/>
    </>)
  }
  const connection = { state: 'connected' as const, message: '모델 1개', modelCount: 1, auth: 'unknown' as const, authMessage: '인증 명령 미지원', checkedAt: now }
  for (const [versionSource, label] of [['cli','CLI 응답'],['package','패키지 정보'],['path','설치 경로']] as const) {
    const html = render({ ...installed[1], installation: 'installed', version: '1.2.3', versionSource, connection })
    for (const text of ['본체 설치됨', 'v1.2.3', label, '연결됨', '인증 미확인', '인증 명령 미지원', '모델 1개']) expect(html).toContain(text)
    expect(html).not.toContain('인증 확인됨')
  }
  const launcher = { ...installed[1], installation: 'runner' as const, runner: 'npx' as const, version: '99', versionIssue: '버전을 알 수 없습니다.' }
  expect(render(launcher)).toContain('npx 실행기만 확인')
  expect(render(launcher)).toContain('버전을 알 수 없습니다.')
  expect(render(launcher)).not.toMatch(/v99|cli-upgrade|패키지 버전 고정/)
  const expired = render({ ...installed[1], connection: { ...connection, checkedAt: now - 300_000 } })
  expect(expired).toContain('확인 전')
  expect(expired).not.toMatch(/인증 명령 미지원|연결됨|모델 1개/)
})
