import { useEffect, useState } from 'react'
import { canSwitchUpdateChannel, type AppUpdate } from '../../shared/app-update'
import { updateVersion } from '../../shared/update-version'
import { WWG_VERSION } from '../../shared/version'
import { Glyph, Mark } from './Mark'

export function useAppUpdate() {
  const [state, set] = useState<AppUpdate>({ channel: 'stable', phase: 'idle' })
  useEffect(() => {
    let initial = true
    const off = window.wwg.onAppUpdate(next => { initial = false; set(next) })
    void window.wwg.appUpdate().then(next => { if (initial) set(next) }, () => {
      if (initial) set({ channel: 'stable', phase: 'error', issue: '업데이트 상태를 읽지 못했습니다.' })
    })
    return () => { initial = false; off() }
  }, [])
  return state
}

export function UpdateShortcut({ state, onOpen }: { state: AppUpdate; onOpen: () => void }) {
  const { phase, version } = state
  if (!version || !['available', 'downloading', 'ready', 'restarting', 'error'].includes(phase)) return null
  return <button className="button update-shortcut" onClick={onOpen}>
    <Glyph name={phase === 'ready' ? 'refreshCli' : 'downloadCli'} size={13} />
    {phase === 'ready' ? '다시 시작하여 적용' : phase === 'downloading' ? '다운로드 중…' :
      phase === 'restarting' ? '다시 시작 중…' : phase === 'error' ? '업데이트 오류' : updateVersion(version)?.test ? '테스트 업데이트' : '앱 업데이트'}
    <span>{version}</span>
  </button>
}

function fileSize(bytes: number) {
  if (bytes < 1000) return bytes + ' B'
  if (bytes < 1_000_000) return (bytes / 1000).toFixed(1) + ' KB'
  return (bytes / 1_000_000).toFixed(1) + ' MB'
}

function DownloadPlan({ size, delta }: Pick<AppUpdate, 'size' | 'delta'>) {
  if (!size) return null
  if (!delta) return <span> · 전체 ZIP {fileSize(size)}</span>
  const percent = delta.savingsPercent
  const savings = percent < 1 ? '1% 미만' : percent > 99 ? '99% 초과' : Math.round(percent) + '%'
  return <>
    <dl className="update-sizes">
      <div><dt>차등 패치 예정 용량</dt><dd>{fileSize(delta.size)}</dd></div>
      <div><dt>전체 ZIP</dt><dd>{fileSize(size)}</dd></div>
      <div><dt>예상 절감률</dt><dd>{savings}</dd></div>
    </dl>
    <p>패치 다운로드나 적용에 실패하면 전체 ZIP을 추가로 받을 수 있습니다.</p>
  </>
}

export function AppUpdateSettings({ state, run }: { state: AppUpdate; run: (work: Promise<unknown>) => void }) {
  const { channel, phase, version, size, delta, issue, checkedAt } = state
  const testing = channel === 'test'
  const isPreview = updateVersion(version)?.test
  const installedPreview = updateVersion(WWG_VERSION)?.test
  const notes = isPreview ? 'tag/v' + version : testing && !version ? '' : 'latest'
  const locked = !canSwitchUpdateChannel(phase)
  const status = {
    disabled: 'Apple Silicon용 WWG 배포 앱에서 업데이트할 수 있습니다.',
    idle: '업데이트 확인 전입니다.',
    checking: 'GitHub에서 새 버전을 확인하고 있습니다…',
    current: installedPreview && !testing ? '설치 가능한 정규판이 없습니다.'
      : testing ? '새로운 정규판이나 테스트판이 없습니다.' : '최신 버전을 사용 중입니다.',
    available: 'WWG ' + version + (isPreview ? ' 테스트판을' : ' 정규판을') + ' 사용할 수 있습니다.',
    downloading: '새 버전을 다운로드하고 서명을 확인하고 있습니다…',
    ready: 'WWG ' + version + ' 설치 준비가 끝났습니다.',
    restarting: 'WWG를 다시 시작할 준비를 하고 있습니다…',
    error: '업데이트를 완료하지 못했습니다.',
  }[phase]
  const ready = phase === 'ready'
  return <section className="app-update">
    <header>
      <Mark size={40} />
      <div><strong>WWG {WWG_VERSION}{installedPreview && ' · 테스트판'}</strong><div>macOS · Apple Silicon</div></div>
    </header>
    <fieldset className="update-channels" disabled={locked}>
      <legend>업데이트 채널</legend>
      {(['stable', 'test'] as const).map(id => (
        <label key={id}>
          <input type="radio" name="update-channel" value={id} checked={channel === id}
            onChange={() => run(window.wwg.setUpdateChannel(id))} />
          <span><strong>{id === 'stable' ? '정규 업데이트' : '테스트 업데이트'}</strong>
            {id === 'stable' ? '정식으로 배포된 버전만 받습니다.' : '정규판과 함께 새 기능을 미리 써 볼 수 있는 테스트판도 받습니다.'}
          </span>
        </label>
      ))}
    </fieldset>
    {locked && phase !== 'disabled' && <p>업데이트 적용 후 채널을 변경할 수 있습니다.</p>}
    {testing && <p>정규판 0.2.0의 테스트판은 0.2.1, 0.2.2 순으로 올라갑니다. 테스트판에는 오류가 있을 수 있습니다.</p>}
    {!testing && installedPreview && <p>정규판 업데이트를 누르면 현재 테스트판이 정규판으로 교체됩니다.</p>}
    <div role="status" aria-live="polite">
      <strong>{status}</strong>
      {(phase === 'available' || phase === 'downloading') && <DownloadPlan size={size} delta={delta} />}
      {checkedAt && <div>마지막 확인 {new Date(checkedAt).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })}</div>}
    </div>
    {issue && <p role="alert" className="notice">{issue}</p>}
    <div className="update-actions">
      <button className="button button-primary" disabled={phase !== 'available' && !ready}
        onClick={() => run(ready ? window.wwg.restartForUpdate() : window.wwg.downloadAppUpdate())}>
        <Glyph name={ready ? 'refreshCli' : 'downloadCli'} size={14} />
        {ready ? '다시 시작하여 적용' : phase === 'downloading' ? '다운로드 중…' : isPreview ? '테스트판 업데이트' : installedPreview ? '정규판 업데이트' : '업데이트'}
      </button>
      {!ready && <button className="button" disabled={!['current', 'available', 'idle', 'error'].includes(phase)}
        onClick={() => run(window.wwg.checkAppUpdate())}>
        <Glyph name="refreshCli" size={13} />{phase === 'checking' ? '확인 중…' : phase === 'error' ? '다시 확인' : '업데이트 확인'}
      </button>}
      <a href={'https://github.com/bangak684/WWG/releases/' + notes} target="_blank" rel="noreferrer">릴리스 노트 <Glyph name="arrowUpRight" size={12} /></a>
    </div>
    <p>{ready || phase === 'downloading'
      ? '다운로드가 끝나면 작업을 마친 뒤 다시 시작하세요. 앱을 종료해도 다음 실행 시 새 버전이 적용됩니다.'
      : '채널을 바꾸면 바로 새 버전을 확인합니다. 앱을 열 때와 이후 4시간마다 자동으로 확인하며, 업데이트를 누르면 다운로드합니다.'}</p>
  </section>
}
