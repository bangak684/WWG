import { useEffect, useState } from 'react'
import { IMAGE_LIMIT } from '../../shared/attachments'
import { DesktopConnect } from './DesktopConnect'
import { TunnelConnect } from './TunnelConnect'
import { ResultFile } from './DotChat'
import { DESKTOP, receiver, type Role, DOT, DOT_GUIDE, MAX_JOBS, STATUSES, ended, type DeskAction, type DeskFile, type DeskSnapshot, type Job } from '../../shared/desk'
import { CLAUDE, type AgentChoice, type SessionView } from '../../shared/types'
import { LOGIN_PROVIDER } from '../../shared/providers'
import { errorText } from './chatLogic'
import { Copy } from './Copy'
import { ConfirmButton } from './ConfirmButton'
import { RequestCard } from './RequestCard'
import { Glyph } from './Mark'
import { agentName, folderName } from './workspace'
import { IMAGE } from '../../shared/image-generation'
import { Prose, RemoteReply, taskSeed } from './Chat'
import { PictureSession } from './Picture'
import { getDraft, putDraft } from './draftShelf'
import { Teams } from './Teams'
import { batchDraft, batchSummary, jobFilter, readBatch, dotDraft, teamDrafts, type JobFilter, type Draft } from './deskHelpers'

type Props = {
  openImage?: () => void
  mainOnly: boolean; page: 'compose' | 'jobs' | null; setPage: (page: 'compose' | 'jobs' | null) => void
  data?: DeskSnapshot; onData: (d: DeskSnapshot) => void; connect: (section: 'dot' | 'desktop') => void
  sessionKey: string
  dir?: string; folders: string[]; agents: AgentChoice[]; first: string; worktree: boolean
  views: Record<string, SessionView>; go: (job: Job) => void
}
type Action = (action: DeskAction) => Promise<DeskSnapshot | undefined>
const fresh = (agent: string, worktree: boolean): Draft => ({ agent, worktree, files: [], prompt: '', model: '', effort: '', environment: '' })
const title = (id: string, agents: AgentChoice[]) => id === DOT ? 'ChatGPT Dot' : id === DESKTOP ? 'ChatGPT 앱' : agentName(id, agents)
const clock = (time: number) => new Date(time).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
const bytes = (size: number) => size < 1024 ? size + ' B' : size < 1048576 ? Math.ceil(size / 1024) + ' KB' : (size / 1048576).toFixed(1) + ' MB'
const phrases = { progress: '진행', question: '질문', answer: '내 답변', extra: '추가 요청', cancel: '취소' }

function Composer({ row, patch, agents, roles, desktop, enabled, connect, problem }: {
  row: Draft; patch: (value: Partial<Draft>) => void; agents: AgentChoice[]; enabled: boolean
  roles: Role[]; desktop: boolean; connect: (page: 'dot' | 'desktop') => void; problem: (text: string) => void
}) {
  const dot = receiver(row.agent)
  const linked = row.agent === DESKTOP ? desktop : enabled
  const role = roles.find((r) => r.id === row.role)
  const [options, setOptions] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const fetchModels = async () => {
    setLoading(true)
    try {
      const models = await window.wwg.cliModels(row.agent === CLAUDE ? 'claude:' + LOGIN_PROVIDER : row.agent, false)
      setOptions(models.map((m) => m.value))
      if (!models.length) problem('이 CLI가 모델 목록을 제공하지 않습니다. 모델 ID를 직접 입력할 수 있습니다.')
    } catch (e) { problem(errorText(e)) }
    finally { setLoading(false) }
  }
  const attach = async () => {
    try {
      const added = await window.wwg.deskFiles()
      if (added.length + row.files.length > 6) throw new Error('작업마다 파일을 6개까지 첨부할 수 있습니다.')
      patch({ files: [...row.files, ...added] })
    } catch (e) { problem(errorText(e)) }
  }
  return <>
    <label className="desk-field">하위 에이전트 역할
      <select value={row.role ?? ''} onChange={(e) => {
        const next = roles.find((r) => r.id === e.target.value)
        if (row.agent === DOT) return patch({ role: next?.id })
        patch({ role: next?.id, agent: next?.agent ?? row.agent, model: next?.model ?? '', effort: next?.effort ?? '', environment: '' })
      }}>
        <option value="">{row.agent === DOT ? 'Dot이 역할 선택' : '직접 실행 · 메인 세션'}</option>
        {roles.map((r) => <option key={r.id} value={r.id} disabled={row.agent !== DOT && !agents.some((a) => a.id === r.agent)}>{r.name} · {title(row.agent === DOT ? DOT : r.agent, agents)}</option>)}
        {row.role && !role && <option disabled value={row.role}>삭제된 역할 · 다시 선택하세요</option>}
      </select>
      <small>{role?.instructions ?? '설정 → 하위 에이전트에서 역할, 지침, CLI와 모델을 관리합니다.'}</small>
    </label>
    <label className="desk-field">에이전트
      <select value={row.agent} onChange={(e) => patch({ role: e.target.value === DOT ? row.role : undefined, agent: e.target.value, model: '', effort: '', environment: '' })}>
        {agents.map((a) => <option key={a.id} value={a.id}>{title(a.id, agents)}</option>)}
        <option value={DESKTOP}>ChatGPT 앱{!desktop && ' · 연결 필요'}</option>
        <option value={DOT}>ChatGPT Dot{!enabled && ' · 연결 필요'}</option>
      </select>
    </label>
    {row.agent === DOT && <small>ChatGPT의 Dot이 작업을 받아 하위 에이전트를 관리합니다. 선택한 역할의 지침과 작업 내용, 첨부만 전달됩니다. 모델과 추론 강도는 요청값입니다.</small>}
    {dot && !linked && <button className="desk-callout" onClick={() => connect(row.agent === DESKTOP ? 'desktop' : 'dot')}>연결 설정 열기 <Glyph name="arrow" /></button>}
    <label className="desk-field">작업 지시
      <textarea aria-label="작업 지시" maxLength={32000} value={row.prompt} placeholder="이 에이전트에 맡길 일과 원하는 결과를 적으세요."
        onChange={(e) => patch({ prompt: e.target.value })} />
    </label>
    <div className="desk-fields">
      <label className="desk-field">모델
        <input disabled={!!row.role && row.agent !== DOT} list="desk-models" maxLength={180} placeholder={dot ? '수신자가 선택' : 'CLI 기본값'} value={row.model} onChange={(e) => patch({ model: e.target.value })} />
        <datalist id="desk-models">{options.map((m) => <option key={m} value={m} />)}</datalist>
      </label>
      <label className="desk-field">추론 강도
        <input disabled={!!row.role && row.agent !== DOT} list="desk-efforts" maxLength={32} placeholder="자동" value={row.effort} onChange={(e) => patch({ effort: e.target.value })} />
        <datalist id="desk-efforts">{(dot ? ['light','standard','extended','heavy','ultra'] : ['low','medium','high','xhigh','max']).map((v) => <option key={v}>{v}</option>)}</datalist>
      </label>
    </div>
    {dot ? <label className="desk-field">실행 환경
      <input value={row.environment} placeholder="자동 · 웹, 코드 실행 등" maxLength={180} onChange={(e) => patch({ environment: e.target.value })} />
    </label> : <div className="desk-line">
      <label><input type="checkbox" checked={row.worktree} onChange={(e) => patch({ worktree: e.target.checked })} /> 별도 워크트리 사용</label>
      <button className="quiet" onClick={fetchModels} disabled={loading || !!row.role}>{loading ? '읽는 중…' : '모델 목록 읽기'}</button>
    </div>}
    <div className="desk-line">
      <button className="button" onClick={attach} disabled={row.files.length >= 6}><Glyph name="plus" size={13} />파일 첨부</button>
      <small>이미지 {IMAGE_LIMIT} · 그 외 8MB · 최대 6개</small>
    </div>
    {row.files.map((f) => <div className="desk-file" key={f.id}><Glyph name="file" size={13} /><strong>{f.name}</strong><small>{bytes(f.size)}</small>
      <button className="icon-button" aria-label={f.name + ' 제외'} onClick={() => patch({ files: row.files.filter((v) => v.id !== f.id) })}><Glyph name="close" size={12} /></button></div>)}
  </>
}

function Connect({ value, act, busy }: { value: DeskSnapshot['bridge']; act: Action; busy: boolean }) {
  const enabled = !!value.url
  const live = Date.now() - value.lastPoll < 45000
  return <div className="desk-connect">
    <div className="desk-line">
      <div><h2>ChatGPT Dot</h2><p>{!enabled ? '연결 꺼짐' : live ? '최근 45초 안에 Dot이 작업을 조회했습니다.' : '로컬 MCP 실행 중 · Dot 수신 대기'}</p></div>
      <button className="button" disabled={busy} onClick={() => void act({ type: 'bridge', enabled: !enabled })}>{enabled ? '연결 끄기' : '로컬 연결만 켜기'}</button>
    </div>
    <p>새 세션에서 ChatGPT Dot을 선택한 뒤 대화창에 지시를 입력하세요. 여러 역할에 맡길 때는 입력창 위의 ‘작업 나누기’를 사용하세요. ChatGPT의 Dot 대화에 수신 안내문을 붙여 넣으면 요청을 받습니다.</p>
    <p>Dot으로 지정한 지시와 첨부 파일만 보냅니다. 터널을 공유하는 사람도 작업을 받을 수 있으므로 본인 전용 터널을 사용하세요. 앱을 종료하면 연결이 꺼집니다.</p>
    <section>
      <h3>1　전용 터널 연결</h3>
      <TunnelConnect key={enabled ? 'on' : 'off'} value={value} act={act} busy={busy} />
      {enabled && <details><summary>터널을 직접 실행하는 경우</summary>
          <p>기존 터널 클라이언트의 MCP 서버 URL에 이 주소를 사용하세요. 연결을 켤 때마다 주소가 바뀝니다.</p>
          <Copy text={() => value.url} label="Dot 수신 주소 복사" />
      </details>}
    </section>
    {enabled && <>
      <section>
        <h3>2　ChatGPT에서 수신 시작</h3>
        <p><a href="https://chatgpt.com/plugins" target="_blank" rel="noreferrer">ChatGPT 웹 플러그인</a>에서 사용자 지정 MCP 서버를 추가하고 위 터널을 선택하세요. 워크스페이스에서 허용해야 사용할 수 있습니다. Dot 대화에 아래 안내문을 붙여 넣으세요.</p>
        <details><summary>도구가 없거나 Unknown tool이 표시되나요?</summary>
          <p>Dot 수신용 플러그인에는 get_current_user와 poll_tasks가 있어야 합니다. wwg_status나 projects_list만 보이면 플러그인 설정에서 전용 터널을 확인하고 도구를 새로고침한 뒤 새 대화에서 선택하세요.</p>
          <p>연결만 확인하려면 get_current_user만 호출하세요. poll_tasks를 호출하면 대기 중인 작업이 시작됩니다.</p>
        </details>
        <Copy text={() => DOT_GUIDE} label="수신 안내문 복사" />
        <details><summary>안내문 보기</summary><p>{DOT_GUIDE}</p></details>
      </section>
      <section>
        <h3>선택 사항　다른 코딩 에이전트에서 Dot에 맡기기</h3>
        <p>WWG 안에서는 HTTP MCP를 지원하는 메인 세션의 입력창에서 ‘Dot 위임’을 선택하세요. 해당 요청에만 이 세션의 Dot 작업 도구를 열어 줍니다.</p>
        <p>로컬 MCP 클라이언트의 스트리밍 HTTP 주소로 사용하세요. 이 주소를 가진 프로그램은 Dot 작업을 보내고 이 경로로 보낸 결과를 볼 수 있습니다. 외부에 공유하지 마세요.</p>
        <Copy text={() => value.agentUrl} label="로컬 에이전트 주소 복사" />
      </section>
    </>}
  </div>
}

export function ConnectionSettings({ section, data, onData }: {
  section: 'dot' | 'desktop'; data?: DeskSnapshot; onData: (d: DeskSnapshot) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const act: Action = async (action) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await window.wwg.desk(action)
      onData(result)
      return result
    } catch (err) { setError(errorText(err)) }
    finally { setBusy(false) }
  }
  return <div className="task-desk connection-settings">
    {error && <p className="desk-error" role="alert">{error}</p>}
    {!data ? <p>연결 정보를 불러오는 중…</p> : section === 'dot'
      ? <Connect value={data.bridge} act={act} busy={busy} />
      : <DesktopConnect value={data.desktop} busy={busy} change={(operation) => void act({ type: 'desktop', operation })} />}
  </div>
}

function Detail({ job, view, go, act, reuse, mainOnly }: { mainOnly: boolean; job: Job; view?: SessionView; go: () => void; act: Action; reuse: () => void }) {
  const [text, setText] = useState('')
  const waiting = job.status === 'waiting'
  const done = ended(job.status)
  const image = job.agent === IMAGE
  const dot = receiver(job.agent) || image
  const send = async () => {
    const result = await act({ type: waiting && dot ? 'answer' : 'extra', id: job.id, text })
    if (result) setText('')
  }
  return <>
    <div className="desk-line"><span className={'desk-status is-' + job.status}>{STATUSES[job.status]}</span>
      <small>{new Date(job.created).toLocaleString('ko-KR')}</small>
      {(dot || view || job.sessionId) && <button className="button" onClick={go}>{mainOnly && (job.role || job.source === 'desktop') ? '필터 해제하고 열기' : '세션 열기'}<Glyph name="arrowUpRight" size={13} /></button>}</div>
    {job.roleName && <details className="desk-events"><summary>역할 · {job.roleName}</summary><p>{job.roleInstructions}</p></details>}
    <p className="desk-prompt">{job.prompt}</p>
    <small>요청　{job.model || '기본 모델'} · {job.effort || '자동'}{dot ? ' · ' + (job.environment || '자동 환경') : job.worktree ? ' · 워크트리' : ''}</small>
    {(job.usedModel || job.usedEffort) && <small>실제　{[job.usedModel, job.usedEffort].filter(Boolean).join(' · ')}</small>}
    {job.files.length > 0 && <small>첨부　{job.files.map((f) => f.name).join(' · ')}</small>}
    {job.status === 'queued' && <p className="desk-callout">작업을 가져갈 때까지 기다립니다. 설정에서 수신 상태를 확인하세요.</p>}
    {job.updates.length > 0 && <details open={!done} className="desk-events"><summary>작업 기록 {job.updates.length}</summary>
      {job.updates.map((e, i) => <div key={i}><small>{clock(e.at)} · {phrases[e.kind]}</small><p>{e.text}</p></div>)}
    </details>}
    {!done && view?.streamingText && <p className="desk-prompt">{view.streamingText.slice(-650)}</p>}
    {!done && view?.pending.map((r) => <RequestCard key={r.id} request={r} sessionKey={view.key} />)}
    {job.error && <p className="desk-error">{job.error}</p>}
    {job.answer && <section className="desk-answer"><div className="desk-line"><h3>최종 답변</h3><Copy text={() => job.answer} /></div>
      {dot ? <RemoteReply text={job.answer} job={job} /> : <PictureSession.Provider value={view?.key ?? ''}><Prose text={job.answer} /></PictureSession.Provider>}</section>}
    {job.artifacts.length > 0 && <section><h3>결과 파일</h3>
      {job.artifacts.map((f) => <ResultFile key={f.id} file={f} job={job} act={act} />)}</section>}
    {done ? <div className="desk-line">{!image && <button className="button" onClick={reuse}>새 작업으로 준비</button>}
      <ConfirmButton label="작업 기록과 첨부·결과 파일 삭제" onConfirm={() => void act({ type: 'remove', id: job.id })}>기록 삭제</ConfirmButton></div> : <>
      {!image && job.status !== 'starting' && <label className="desk-field">{waiting && dot ? '질문에 답하기' : '추가 요청'}
        <textarea rows={2} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} placeholder={dot ? '전달할 내용을 적으세요.' : '현재 차례가 끝난 후 같은 세션에서 이어서 실행합니다.'} /></label>}
      <div className="desk-line">
        <button className="button" onClick={() => void act({ type: 'cancel', id: job.id })}>작업 취소</button>
        {!image && <button className="button button-primary" disabled={!text.trim()} onClick={send}>{waiting && dot ? '답변 보내기' : '추가 요청 보내기'}</button>}
      </div>
    </>}
  </>
}

export function ChatTasks({ openImage, data, onData, mainOnly, page, setPage, connect, sessionKey, dir, folders, agents, first, worktree, views, go }: Props) {
  const close = () => setPage(null)
  const [saved] = useState(() => readBatch(getDraft('batch')?.text))
  const [drafts, setDrafts] = useState<Draft[]>(() => saved?.rows ?? [])
  const [missingFiles, setMissingFiles] = useState(!!saved?.hadFiles)
  const [search, setSearch] = useState('')
  const [index, setIndex] = useState(0)
  const [project, setProject] = useState(saved?.project ?? '')
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<JobFilter>('all')
  useEffect(() => {
    if (!drafts.length) return
    putDraft({ id: 'batch', kind: 'batch', title: '작업 나누기', dir: project, agent: '', session: null, text: batchDraft(drafts, project, missingFiles) })
  }, [drafts, project, missingFiles])
  useEffect(() => {
    if (page !== 'compose') return
    if (drafts.some((d) => d.prompt || d.files.length || d.role || d.model || d.effort || d.environment) || drafts.length > 1) return
    setDrafts([fresh(first === IMAGE ? agents[0]?.id || DOT : first || DOT, !receiver(first) && worktree)])
    setIndex(0)
    setProject(dir ?? folders[0] ?? '')
  }, [page, sessionKey])
  const act: Action = async (action) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await window.wwg.desk(action)
      onData(result)
      return result
    } catch (err) { setError(errorText(err)) }
    finally { setBusy(false) }
  }
  const submit = async () => {
    const snapshot = await act({ type: 'submit', dir: allDot ? '' : project, rows: drafts.map((d) => ({ ...d, files: d.files.map((f) => f.id) })) })
    if (!snapshot) return
    setSelected(snapshot.jobs[0].id)
    setDrafts([allDot ? fresh(DOT, false) : fresh(first === IMAGE ? agents[0]?.id || DOT : first || DESKTOP, worktree)])
    setIndex(0)
    setFilter('all')
    setSearch('')
    const job = snapshot.jobs[0]
    if (job.agent !== IMAGE && !receiver(job.agent) && !job.key && !job.sessionId) setPage('jobs')
    go(job)
  }
  const active = data?.active ?? 0
  const draft = drafts[index]
  const allDot = drafts.length > 0 && drafts.every((r) => r.agent === DOT)
  const dotCount = drafts.filter((d) => receiver(d.agent)).length
  const unfinished = drafts.findIndex((r) => !r.prompt.trim())
  const invalid = drafts.findIndex((r) => !receiver(r.agent) && !agents.some((a) => a.id === r.agent) ||
    r.role && !data?.roles.some((v) => v.id === r.role && (r.agent === DOT || (v.agent === r.agent && v.effort === r.effort && v.model === r.model))))
  const canSend = !missingFiles && invalid < 0 && (allDot || folders.includes(project)) && drafts.length + active <= MAX_JOBS && drafts.every((d) => d.prompt.trim() && (d.agent === DOT ? data?.bridge.url : d.agent === DESKTOP ? data?.desktop.enabled : agents.some((a) => a.id === d.agent)))
  const jobs = (data?.jobs ?? []).filter((j) => jobFilter(j, filter, search))
  const current = jobs.find((j) => j.id === selected) ?? jobs[0]
  const add = (item: Draft) => { setIndex(drafts.length); setDrafts([...drafts, item]) }
  const patch = (value: Partial<Draft>) => setDrafts((old) => old.map((d, i) => i === index ? { ...d, ...value } : d))
  const change = (next: 'compose' | 'dot' | 'desktop') => {
    setError('')
    if (next === 'compose') setPage(next)
    else connect(next)
  }
  return <section className="chat-tasks" aria-label="대화 작업">
    <div className="task-actions">
      <button className="quiet" aria-expanded={page === 'compose'} disabled={busy} onClick={() => { setError(''); setPage(page === 'compose' ? null : 'compose') }}>
        <Glyph name="parallel" size={13} />작업 나누기</button>
      <button className="quiet" aria-expanded={page === 'jobs'} disabled={busy} onClick={() => { setError(''); setPage(page === 'jobs' ? null : 'jobs') }}>
        <Glyph name="clock" size={13} />작업 기록{active > 0 && ' · ' + active}</button>
      {!page && openImage && <button className="quiet image-action" title="기존 ChatGPT 로그인으로 GPT 이미지 대화 열기" onClick={openImage}>
        <Glyph name="photo" size={14} />{first === IMAGE ? '새 이미지 대화' : '이미지 생성'}</button>}
      {page && <button className="quiet" onClick={close}>접기</button>}
    </div>
    {page && <div className="task-desk inline-tasks">
    {error && <p role="alert" className="desk-error">{error}</p>}
    {page === 'compose' && draft && <div className="desk-layout">
      <aside><div className="desk-line"><strong>작업 목록</strong><small>{drafts.length} / {MAX_JOBS}</small></div>
        {allDot ? <div className="desk-callout">
          <strong>ChatGPT Dot · {drafts.length}개</strong>
          <p>{!data?.bridge.url ? '먼저 Dot을 연결하세요.' : Date.now() - data.bridge.lastPoll < 45000 ? '최근 Dot 수신 확인' : 'Dot 대화에서 수신 안내문을 실행하세요.'}</p>
          <Copy text={() => DOT_GUIDE} label="수신 안내문 복사" />
          <button className="quiet" onClick={() => change('dot')}>Dot 연결</button>
        </div> : <button className="desk-add" title="지시와 역할, 첨부를 유지하고 로컬 모델 설정을 초기화합니다. 시작 전까지 전송하지 않습니다."
          onClick={() => setDrafts(drafts.map(dotDraft))}>전체를 Dot에 맡기기</button>}
        {drafts.map((row, i) => <button className="desk-row" key={i} aria-pressed={index === i} onClick={() => setIndex(i)}>
          <small>{String(i + 1).padStart(2, '0')}　{data?.roles.find((r) => r.id === row.role)?.name ?? title(row.agent, agents)}</small>
          <strong>{row.prompt.trim() || '새 작업'}</strong>
        </button>)}
        {drafts.length < MAX_JOBS && <button className="desk-add" onClick={() => add(allDot ? fresh(DOT, false) : fresh(first === IMAGE ? agents[0]?.id || DOT : first || DESKTOP, worktree))}><Glyph name="plus" size={12} />작업 추가</button>}
        {drafts.length > 1 && !!draft.prompt.trim() && drafts.some((r) => !r.prompt.trim()) &&
          <button className="desk-add" onClick={() => setDrafts(drafts.map((r) => r.prompt.trim() ? r : { ...r, prompt: draft.prompt }))}>빈 작업에 현재 지시 채우기</button>}
        <Teams key={data ? 'ready' : 'loading'} roles={data?.roles ?? []} initial={drafts.flatMap((r) => r.role ? [r.role] : [])} apply={(team) => {
          try {
            const keep = drafts.filter((r) => r.prompt.trim() || r.files.length || r.role || r.model || r.effort)
            const next = teamDrafts(team, data?.roles ?? [], agents.map((a) => a.id), draft.prompt, draft.worktree, allDot)
            // 단독 공통 지시는 역할들에 복사한다. 개별 지시나 첨부가 있는 행은 유지한다.
            const existing = keep.length === 1 && keep[0] === draft && !draft.role && !draft.files.length && !draft.model && !draft.effort ? [] : keep
            if (existing.length + next.length > MAX_JOBS) throw new Error('작성 중인 작업을 포함해 6개까지 준비할 수 있습니다.')
            setError('')
            setIndex(existing.length)
            setDrafts([...existing, ...next])
          } catch (e) { setError(errorText(e)) }
        }} />
      </aside>
      <section className="desk-pane">
        <div className="desk-line"><h3>작업 {index + 1}</h3><div>
          {!draft.prompt && !!taskSeed(sessionKey).trim() && <button className="quiet" onClick={() => patch({ prompt: taskSeed(sessionKey) })}>대화 초안 복사</button>}
          <button className="quiet" disabled={drafts.length >= MAX_JOBS} onClick={() => add({ ...draft })}>복제</button>
          <button className="quiet" disabled={drafts.length === 1} onClick={() => { setDrafts(drafts.filter((_, i) => i !== index)); setIndex(Math.max(0, index - 1)) }}>빼기</button>
        </div></div>
        {missingFiles && <div className="desk-callout">초안의 텍스트를 복원했습니다. 첨부는 다시 선택하세요.
          <button className="button" onClick={() => setMissingFiles(false)}>확인</button></div>}
        {!allDot && <label className="desk-field">프로젝트 · 전체 작업
          <select aria-label="작업 프로젝트" value={project} onChange={(e) => setProject(e.target.value)}>
            {!folders.includes(project) && <option value="">폴더를 다시 선택하세요</option>}
            {folders.map((f) => <option key={f} value={f}>{f}</option>)}
          </select></label>}
        <Composer key={index + ':' + draft.agent} row={draft} patch={patch} agents={agents} roles={data?.roles ?? []} desktop={!!data?.desktop.enabled} enabled={!!data?.bridge.url} connect={change} problem={setError} />
      </section>
    </div>}
    {page === 'compose' && <footer>
      <small>{!allDot && !folders.includes(project) ? '프로젝트 폴더를 선택하세요.' : invalid >= 0 ? (invalid + 1) + '번 작업의 역할 또는 CLI를 다시 선택하세요.' : unfinished >= 0 ? (unfinished + 1) + '번 작업에 지시를 입력하세요.' : active + drafts.length > MAX_JOBS ? '실행·대기 중인 작업 ' + active + '개를 포함해 최대 6개입니다.' : allDot ? 'Dot에 역할 지침, 작업 내용과 첨부를 전송합니다. Mac의 프로젝트 폴더는 공유하지 않습니다.' : dotCount ? 'ChatGPT 작업 ' + dotCount + '개의 지시와 첨부 파일이 외부로 전송됩니다.' : drafts.filter((d) => !d.worktree).length > 1 ? '같은 폴더의 파일을 동시에 수정하면 충돌할 수 있습니다.' : '시작하면 각 작업의 지시를 바로 보냅니다.'}</small>
      <button className="button button-primary" disabled={busy || !canSend} onClick={submit}>{drafts.length}개 작업 시작 <Glyph name="arrow" /></button>
    </footer>}
    {page === 'jobs' && <div className="desk-layout">
      <aside><select aria-label="작업 필터" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
        <option value="all">모든 작업</option><option value="active">진행 및 대기</option><option value="waiting">답변 필요</option><option value="failed">실패 · 응답 없음</option><option value="done">끝난 작업</option>
      </select>
        <input className="job-search" type="search" aria-label="작업 검색" value={search} placeholder="작업, 답변, 파일 찾기" onChange={(e) => setSearch(e.target.value)} />
        {current && <Copy label="묶음 결과 전체 복사" text={() => batchSummary(data?.jobs.filter((j) => j.group === current.group) ?? [])} />}
        {jobs.map((job, i) => <div key={job.id}>
          {job.group !== jobs[i - 1]?.group && <small className="desk-group">{clock(job.created)} · {job.thread ? '대화' : job.source === 'agent' ? (job.primary ?? '외부 에이전트') + ' → Dot' : !job.dir && job.agent === DOT ? 'ChatGPT Dot' : (job.source === 'desktop' ? 'ChatGPT · ' : '') + folderName(job.dir)}</small>}
          <button className="desk-row" aria-pressed={current?.id === job.id} onClick={() => setSelected(job.id)}>
            <small><span className={'desk-status is-' + job.status}>{STATUSES[job.status]}</span> {job.roleName ?? title(job.agent, agents)}</small>
            <strong>{job.prompt}</strong>
          </button>
        </div>)}
      </aside>
      <section className="desk-pane">{current ? <Detail mainOnly={mainOnly} key={current.id} job={current} view={views[current.key ?? '']} act={act}
        go={() => { close(); go(current) }} reuse={() => {
          const next = { ...fresh(current.agent, current.worktree), role: current.role, prompt: current.prompt, environment: current.environment, model: current.model, effort: current.effort }
          if (drafts.length === 1 && !drafts[0].prompt && !drafts[0].files.length && !drafts[0].role) {
            setProject(folders.includes(current.dir) ? current.dir : project)
            setDrafts([next])
            setIndex(0)
          } else if (drafts.length < MAX_JOBS) add(next)
          else return setError('작성 중인 지시가 6개입니다.')
          change('compose')
          if (current.files.length) setError('첨부 파일은 다시 선택하세요.')
        }} /> : <p className="none">표시할 작업이 없습니다.</p>}</section></div>}
    </div>}
  </section>
}
