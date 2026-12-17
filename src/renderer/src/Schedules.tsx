import { useState } from 'react'
import { describeRepeat, formatWhen } from '../../shared/schedule'
import { type AgentChoice, type Repeat, type Schedule } from '../../shared/types'
import { ConfirmButton } from './ConfirmButton'
import { Glyph } from './Mark'

type Kind = Repeat['kind']

// datetime-local 입력값은 지역 시간이다
export function toRepeat(kind: Kind, when: string, minutes: string): Repeat | null {
  if (kind === 'once') {
    const at = new Date(when).getTime()
    return Number.isFinite(at) && when !== '' ? { kind, at } : null
  }
  if (kind === 'daily') return /^\d{2}:\d{2}$/.test(when) ? { kind, time: when } : null
  const n = Number(minutes)
  return Number.isInteger(n) && n > 0 ? { kind, minutes: n } : null
}

function Form({ dir, agents, run, onDone }: { dir: string; agents: AgentChoice[]; run: (p: Promise<unknown>) => void; onDone: () => void }) {
  const [prompt, setPrompt] = useState('')
  const [kind, setKind] = useState<Kind>('daily')
  const [when, setWhen] = useState('09:00')
  const [minutes, setMinutes] = useState('60')
  const [selected, setAgent] = useState('codex')
  const agent = agents.some((a) => a.id === selected) ? selected : agents[0]?.id ?? ''
  const [worktree, setWorktree] = useState(false)
  const repeat = toRepeat(kind, when, minutes)
  const changeKind = (k: Kind) => {
    setKind(k)
    setWhen(k === 'daily' ? '09:00' : '')
  }
  return (
    <form
      className="schedule-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (!agent || !repeat || !prompt.trim()) return
        run(window.wwg.addSchedule({ workspace: dir, agent, prompt, repeat, worktree }).then(onDone))
      }}
    >
      <textarea aria-label="예약할 요청" placeholder="정해진 때에 보낼 요청" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} />
      <div className="schedule-when">
        <select aria-label="반복" value={kind} onChange={(e) => changeKind(e.target.value as Kind)}>
          <option value="once">한 번</option>
          <option value="daily">매일</option>
          <option value="interval">간격</option>
        </select>
        {kind === 'once' && <input aria-label="실행 시각" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />}
        {kind === 'daily' && <input aria-label="실행 시각" type="time" value={when} onChange={(e) => setWhen(e.target.value)} />}
        {kind === 'interval' && (
          <label>
            <input aria-label="간격(분)" type="number" min={5} step={5} value={minutes} onChange={(e) => setMinutes(e.target.value)} />분마다
          </label>
        )}
      </div>
      <div className="schedule-when">
        {agents.length > 1 && (
          <select aria-label="사용 CLI" value={agent} onChange={(e) => setAgent(e.target.value)}>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        )}
        <label title="실행할 때마다 새 브랜치와 워크트리를 만들어 그 안에서 돈다">
          <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} /> 워크트리
        </label>
      </div>
      <div className="schedule-when">
        <button type="submit" className="button button-primary" disabled={!agent || !repeat || !prompt.trim()}>예약</button>
        <button type="button" className="button" onClick={onDone}>취소</button>
      </div>
    </form>
  )
}

// 폴더 아래에 그 폴더의 예약을 보여 준다. 예약은 앱이 켜져 있는 동안만 돈다
export function FolderSchedules({ dir, schedules, agents, run }: { dir: string; schedules: Schedule[]; agents: AgentChoice[]; run: (p: Promise<unknown>) => void }) {
  const [adding, setAdding] = useState(false)
  const mine = schedules.filter((s) => s.workspace === dir)
  return (
    <div className="schedules">
      {mine.length > 0 && (
        <ul className="schedule-list" aria-label="예약">
          {mine.map((s) => (
            <li key={s.id} className={s.enabled ? 'schedule' : 'schedule schedule-off'}>
              <span className="schedule-head">
                <Glyph name="clock" size={12} />
                <span className="schedule-repeat">{describeRepeat(s.repeat)}{s.worktree && ' · 워크트리'}</span>
                <button className="icon-button" disabled={!agents.some((a) => a.id === s.agent)} title="지금 한 번 실행" aria-label="지금 실행" onClick={() => run(window.wwg.runScheduleNow(s.id))}><Glyph name="play" size={12} /></button>
                <button className="icon-button" disabled={!s.enabled && !agents.some((a) => a.id === s.agent)} title={s.enabled ? '끄기' : '켜기'} aria-label="예약 켜짐" aria-pressed={s.enabled} onClick={() => run(window.wwg.setScheduleEnabled(s.id, !s.enabled))}><Glyph name={s.enabled ? 'pause' : 'circle'} size={12} /></button>
                <ConfirmButton label="예약 지우기" onConfirm={() => run(window.wwg.removeSchedule(s.id))}>×</ConfirmButton>
              </span>
              <span className="schedule-prompt" title={s.prompt}>{s.prompt}</span>
              <span className="schedule-meta">
                {s.enabled && s.nextRun !== null ? `다음 ${formatWhen(s.nextRun)}` : '꺼짐'}
                {s.lastResult && ` · ${s.lastRun !== null ? `${formatWhen(s.lastRun)} ` : ''}${s.lastResult}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {adding ? <Form dir={dir} agents={agents} run={run} onDone={() => setAdding(false)} /> : <button className="quiet schedule-add" onClick={() => setAdding(true)}><Glyph name="plus" size={12} /><span>예약</span></button>}
    </div>
  )
}
