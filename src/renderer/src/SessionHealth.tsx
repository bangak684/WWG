import { useEffect, useRef, useState } from 'react'
import { causes } from '../../shared/diagnostics'
import { averageSpeed, QUIET_AFTER_MS, type ProcessLoad, type ProcessSample, type SessionHealth } from '../../shared/session-health'
import { CLAUDE, type SessionView } from '../../shared/types'
import { WWG_VERSION } from '../../shared/version'
import { elapsed, errorText } from './chatLogic'
import { Copy } from './Copy'
import { Glyph } from './Mark'
import { viewActivity } from './sessionActivity'
import { rateLabel } from './TurnMeter'
import { useBackdropClose } from './useBackdropClose'

const linkNames: Record<SessionHealth['connection'], string> = {
  connecting: '연결 중', connected: '연결됨', standby: '실행 준비', recovering: '연결 복원 중', lost: '연결 끊김', stopping: '중단 중',
}
const phaseNames = { waiting: '응답 준비 중', reasoning: '추론 중', answer: '답변 작성 중', tool: '도구 실행 중' }

function since(now: number, at: number) {
  return now - at < 1000 ? '방금' : elapsed(now - at) + ' 전'
}
function duration(ms: number) {
  if (ms < 1000) return Math.max(0, Math.round(ms)) + 'ms'
  if (ms < 60_000) return (ms / 1000).toFixed(1) + '초'
  return elapsed(ms)
}

export function sessionStatus(view: SessionView, now: number, displayState?: SessionView['state']) {
  const h = view.health
  const link = h?.connection ?? 'standby'
  const background = view.tasks.some(x => x.status === 'running')
  const group = displayState ?? viewActivity(view)
  const ownRequest = view.state === 'requires_action' || !!view.pending.length
  const waiting = ownRequest || group === 'requires_action'
  const active = view.state === 'running' || group === 'running'
  const delegated = !ownRequest && (waiting || (active && view.state !== 'running'))
  const busy = active || waiting || !!view.changingMode || !!view.teamId || background
  // 하위 작업이 진행 중일 때 상위 CLI의 마지막 신호로 응답 지연을 판정하지 않는다.
  const quiet = !!(h && view.state === 'running' && !waiting && link === 'connected' && now - h.lastSignalAt >= QUIET_AFTER_MS)
  const canReconnect = !busy && !['connecting', 'recovering', 'stopping'].includes(link) &&
    !(view.agent !== CLAUDE && view.sessionId && h?.canResume === false) && !(view.agent === CLAUDE && link === 'standby' && !h?.cause)
  const label = link === 'stopping' ? linkNames.stopping
    : delegated ? waiting ? '하위 응답 대기' : background ? '백그라운드 작업 중' : '하위 작업 중'
    : waiting ? '응답 대기' : quiet ? '새 신호 없음'
    : link === 'lost' || link === 'recovering' || link === 'connecting' ? linkNames[link]
    : view.compacting ? '압축 중' : view.state === 'error' ? '오류'
    : active ? phaseNames[h?.phase ?? 'waiting'] : linkNames[link]
  const tone = delegated ? group : waiting || quiet || link === 'recovering' ? 'requires_action'
    : link === 'lost' ? 'error' : view.state
  return { label, tone, link: linkNames[link], active, waiting, delegated, quiet, canReconnect }
}

export function healthRows(view: SessionView, now: number) {
  const h = view.health
  const from = view.turnStartedAt
  const active = view.state === 'running' || view.state === 'requires_action'
  const first = h?.firstOutputAt
  const end = h?.finishedAt
  const average = averageSpeed(view)
  const rate = view.state === 'running' && !sessionStatus(view, now).quiet && view.turnLive?.phase !== 'done' ? view.turnLive?.rate : undefined
  const label = average?.scope === 'request' ? '요청 평균' : average?.scope === 'generation' ? '생성 구간 평균' : '답변 구간 평균'
  const rows: [string, string][] = [
    ['마지막 신호', h ? since(now, h.lastSignalAt) : '기록 없음'],
    ['연결 유지', h?.connectedAt == null ? '—' : elapsed(now - h.connectedAt)],
    ['첫 답변까지', from != null && first != null && first >= from ? duration(first - from) : active ? '첫 답변 대기' : '—'],
    ['요청 시간', from == null || (!active && end == null) ? '—' : duration((end ?? now) - from)],
    [rate != null ? '현재 속도' : label, rate != null ? rateLabel(rate) : average ? rateLabel(average.rate) : '—'],
    ['최고 속도', h?.peakRate ? rateLabel(h.peakRate) : '—'],
  ]
  if (rate != null && average) rows.push([label, rateLabel(average.rate)])
  const tokens = view.turnUsage?.outputTokens
  if (tokens != null && !view.turnUsageInterim) rows.push(['출력 보고', tokens.toLocaleString('ko-KR') + ' 토큰'])
  else if (view.turnLive && (!view.turnLive.estimated || view.turnLive.outputTokens > 0)) rows.push([view.turnLive.estimated ? '출력 추정' : '출력 보고', view.turnLive.outputTokens.toLocaleString('ko-KR') + ' 토큰'])
  return rows
}

function loadSummary(load: ProcessLoad) {
  return ['CPU ' + load.cpu + '%', load.rssMiB.toLocaleString('ko-KR') + ' MiB', '프로세스 ' + load.processes + '개'].join(' · ')
}

export function healthReport(view: SessionView, now: number, sample?: ProcessSample | null, displayState?: SessionView['state']) {
  // 사용자 지정 CLI 이름과 모델 식별자에도 주소나 비밀값이 들어갈 수 있다.
  const agent = ['claude', 'codex', 'deepseek', 'opencode', 'gemini', 'agy'].includes(view.agent) ? view.agent : '기타 CLI'
  const status = sessionStatus(view, now, displayState)
  const issue = view.health?.cause
  return ['WWG ' + WWG_VERSION + ' · ' + agent, '연결 · ' + status.link, '상태 · ' + status.label,
    ...healthRows(view, now).map(([key, value]) => key + ' · ' + value),
    ...(issue ? ['최근 오류 · ' + causes[issue][0]] : []),
    ...(sample?.cli ? ['현재 CLI · ' + loadSummary(sample.cli)] : []),
    ...(sample ? ['앱 전체 · ' + loadSummary(sample.app)] : []),
  ].join('\n')
}

type Props = { view: SessionView; displayState?: SessionView['state']; cli: string; onDiagnostics?: () => void }

function ResourceRows({ sample }: { sample: ProcessSample | null | undefined }) {
  if (!sample) return <p className="health-muted">{sample === undefined ? '자원 사용량을 읽는 중…' : '이 Mac에서 프로세스 사용량을 확인할 수 없습니다.'}</p>
  return <>
    <dl className="health-resources">
      <div><dt>현재 CLI</dt><dd>{sample.cli ? loadSummary(sample.cli) : '연결된 프로세스 정보 없음'}</dd></div>
      <div><dt>앱 전체</dt><dd>{loadSummary(sample.app)}</dd></div>
    </dl>
    <p className="health-muted">앱 전체에는 연결한 CLI와 하위 프로세스가 포함됩니다. CPU는 코어 1개당 100%이며 메모리는 RSS 합계입니다.</p>
  </>
}

function HealthDialog({ view, displayState, cli, now, onClose, onDiagnostics }: Props & { now: number; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [sample, setSample] = useState<ProcessSample | null>()
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState('')
  const [failure, setFailure] = useState('')
  const backdrop = useBackdropClose()
  const status = sessionStatus(view, now, displayState)
  const h = view.health
  const issue = h?.cause && causes[h.cause]
  const close = () => dialog.current?.close()
  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    let closed = false
    let timer: ReturnType<typeof setTimeout>
    setSample(undefined)
    const refresh = async () => {
      const next = await window.wwg.processSample(view.key).catch(() => null)
      if (closed) return
      setSample(next)
      timer = setTimeout(refresh, 3000)
    }
    void refresh()
    return () => { closed = true; clearTimeout(timer) }
  }, [view.key, h?.connection])
  useEffect(() => { setMessage(''); setFailure('') }, [view.turnId])
  const reconnect = async () => {
    setWorking(true)
    setMessage('')
    setFailure('')
    try {
      await window.wwg.reconnect(view.key)
      setMessage(view.agent === CLAUDE ? '다음 전송에서 Claude Code를 새로 실행합니다.' : '같은 대화에 다시 연결했습니다.')
    } catch (err) { setFailure(errorText(err)) }
    finally { setWorking(false) }
  }
  const note = status.quiet ? '1분 이상 새 신호가 없습니다. 긴 추론이나 도구 실행 중일 수 있습니다. 대화를 확인하고 필요할 때만 중단하세요.'
    : status.delegated && status.waiting ? '하위 에이전트의 요청이 있습니다. 요약 또는 작업함에서 응답하세요.'
    : status.delegated ? '진행 중인 작업을 요약에서 확인하세요. 아래 응답 기록은 상위 대화 기준입니다.'
    : status.waiting ? '확인이 필요한 요청이 있습니다. 대화로 돌아가 응답하세요.'
    : h?.connection === 'stopping' ? '중단을 요청했습니다. 8초 안에 응답이 없으면 이 CLI의 연결을 닫습니다.'
    : h?.connection === 'recovering' ? '같은 대화에 다시 연결하고 있습니다. 복원되면 전송 대기 중인 글만 이어 보냅니다.'
    : issue ? issue.join(' · ')
    : h?.connection === 'standby' ? '메시지를 보낼 때 이 Mac의 CLI를 실행합니다.'
    : view.agent !== CLAUDE && h?.canResume === false && view.sessionId ? '이 CLI는 이전 대화 다시 연결을 지원하지 않습니다.'
    : status.active ? '첫 답변까지 걸린 시간은 사용자에게 보이는 첫 답변 조각을 기준으로 합니다.'
    : '이미 보낸 글은 다시 전송하지 않습니다. 보류한 글은 전송 재개를 눌러 보내세요.'
  return <dialog ref={dialog} className="sheet health-dialog" aria-label="세션 진단" onClose={onClose} {...backdrop}>
    <header>
      <h2>세션 진단</h2>
      <button type="button" className="icon-button" aria-label="진단 닫기" onClick={close}><Glyph name="close" size={16} /></button>
    </header>
    <section className="health-body" aria-label="연결과 응답 기록">
      <div className="health-title">
        <strong title={cli}>{cli}</strong>
        <span className={'chat-state chat-state-' + status.tone}><span className={'dot dot-' + status.tone} />{status.label}</span>
      </div>
      <p className={status.quiet || issue ? 'health-hint health-attention' : 'health-hint'} role="status">{note}</p>
      <dl className="health-grid">
        {healthRows(view, now).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <p className="health-muted">속도는 수신 간격으로 추정합니다. 요청 평균에는 답변 대기와 도구 실행이 포함됩니다. 표본이 부족한 항목에는 수치가 표시되지 않습니다.</p>
      <h3>프로세스 사용량</h3>
      <ResourceRows sample={sample} />
    </section>
    {(failure || message) && <p className={failure ? 'notice' : 'health-hint'} role={failure ? 'alert' : 'status'}>{failure || message}</p>}
    <footer>
      <div className="health-actions">
        <Copy label="진단 복사" text={() => healthReport(view, now, sample, displayState)} />
        {onDiagnostics && <button className="quiet" onClick={() => { close(); onDiagnostics() }}>오류 기록</button>}
        <span className="spacer" />
        {(status.waiting || status.active) ? <button className="button button-primary" onClick={close}>대화로 돌아가기</button> :
          <button type="button" className="button button-primary" disabled={working || !status.canReconnect} onClick={reconnect}>
            <Glyph name="refreshCli" size={14} />{working ? '연결 중…' : view.agent === CLAUDE ? '연결 초기화' : '다시 연결'}
          </button>}
      </div>
      <p className="health-muted">진단 복사 시 대화·경로·모델명·인증 정보는 제외됩니다.</p>
    </footer>
  </dialog>
}

export function ConnectionStatus(props: Props) {
  const { view } = props
  const [open, setOpen] = useState(false)
  const [, tick] = useState(0)
  const ticking = open || view.state === 'running'
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => tick(i => i + 1), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  const now = Date.now()
  const status = sessionStatus(view, now, props.displayState)
  const { label, tone, delegated } = status
  return <>
    <button type="button" className={'chat-state chat-state-' + tone + ' health-trigger'}
      title={!delegated && status.quiet ? '1분 이상 새 신호 없음 · 세션 진단 열기' : '세션 진단 열기 · 연결, 응답 속도, 프로세스 사용량'}
      aria-label={'세션 진단 · ' + label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <span className={'dot dot-' + tone} />
      {label}
      {!delegated && status.active && view.turnStartedAt != null && <span className="chat-elapsed">{elapsed(now - view.turnStartedAt)}</span>}
      <Glyph name="activity" size={14} />
    </button>
    {open && <HealthDialog {...props} now={now} onClose={() => setOpen(false)} />}
  </>
}
