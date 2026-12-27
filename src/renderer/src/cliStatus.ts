import type { AgentSettings } from '../../shared/agents'
import { freshCliCheck, type CliActivity, type CliCheck, type CliInstallation } from '../../shared/cli'

export function freshCheck(check: CliCheck, now: number) {
  return Number.isFinite(check.checkedAt) && freshCliCheck(check.checkedAt, now)
}

// 닫은 보고서는 되살리지 않고, 프로필·설치 경로가 바뀌어 무효가 된 행만 걷어낸다.
export function reconcileActivity(current: CliActivity, snapshot: CliActivity): CliActivity {
  if (current.action || snapshot.action) return snapshot
  if (!current.results.length) return current
  const byId = new Map(snapshot.results.map(row => [row.id, row]))
  const results = current.results.filter(row => {
    const latest = byId.get(row.id)
    return latest?.state === row.state && latest.message === row.message
  })
  return results.length === current.results.length ? current : { ...current, results }
}

// 인증 유효기간이 연결 결과의 표시 시간보다 짧으면 메인에서 해당 보고 항목을 먼저 철회한다.
// 사용자가 결과 창을 닫아도 마지막 인벤토리와 대조한다. 별개의 관리 작업은 만료 근거로 쓰지 않는다.
export function refreshCliRows(installed: CliInstallation[], prior: CliActivity, latest: CliActivity, verified?: CliInstallation[]) {
  const busy = latest.busyIds && new Set(latest.busyIds)
  // 창 복귀 시 파일만 대조한 목록으로 이전 확인을 철회할 수 있다. 만료·삭제된 결과를 다시 넣지는 않는다.
  const checks = verified && new Map(verified.map(row => [row.id, row.connection?.checkedAt]))
  const shrank = !prior.action && !latest.action && prior.total === latest.total && prior.results.length > latest.results.length
  const retired = new Map(shrank ? prior.results.map(row => [row.id, row]) : [])
  if (shrank) for (const row of latest.results) {
    const old = retired.get(row.id)
    if (old?.state !== row.state || old.message !== row.message) {
      retired.clear()
      break
    }
    retired.delete(row.id)
  }
  let changed = false
  const rows = installed.map(info => {
    const report = retired.get(info.id)
    const withdrawn = report && info.connection?.state === report.state && info.connection.message === report.message
    const replaced = checks && checks.get(info.id) !== info.connection?.checkedAt
    const connection = withdrawn || replaced ? undefined : info.connection
    const inUse = busy?.has(info.id) ?? info.busy
    if (inUse === info.busy && connection === info.connection) return info
    changed = true
    return { ...info, busy: inUse, connection }
  })
  return changed ? rows : installed
}

export function cliStatus(cli: AgentSettings, info: CliInstallation | undefined, now: number) {
  // 구버전 인벤토리에서만 명령과 경로로 설치 형태를 추정한다.
  const legacyAdapter = cli.id === 'codex' && cli.command === 'npx' && info?.path === null
  const installation = info?.installation ?? (!cli.installed ? 'missing' : info?.runner || legacyAdapter ? 'runner' : 'installed')
  const runner = installation === 'runner'
  const adapterOnly = runner && cli.id === 'codex' && info?.path === null
  const installed = installation === 'installed'
  const runnable = cli.installed && installation !== 'missing'
  const result = runnable && info?.connection && freshCheck(info.connection, now) ? info.connection : undefined
  const check = result?.state === 'connected' && result.auth === 'login' ? { ...result, state: 'login' as const } : result
  const auth = check?.state === 'login' ? 'login' : check?.auth ?? 'unknown'
  const version = installed ? info?.version : undefined
  return { installation, installed, runner, adapterOnly, runnable, check, auth, version,
    managed: installed && runnable && !!info?.update }
}

export type CliStatus = ReturnType<typeof cliStatus>
