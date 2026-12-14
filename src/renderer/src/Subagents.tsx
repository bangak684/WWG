import { useEffect, useState } from 'react'
import { MAX_ROLE_LENGTH, SUBAGENT_LIMITS, subagentChoice, type SubagentChoice, type SubagentSettings } from '../../shared/subagents'
import { CLAUDE, type AgentChoice } from '../../shared/types'

type Props = { agents: AgentChoice[]; run: (work: Promise<unknown>) => void }

export function SubagentSettingsForm({ agents, run }: Props) {
  const [state, setState] = useState<{ saved: SubagentSettings; pending: SubagentSettings | null } | null>(null)
  useEffect(() => {
    run(window.wwg.subagentSettings().then((saved) => setState((s) => s ?? { saved, pending: null })))
  }, [run])
  const current = state?.pending ?? state?.saved
  if (!current) return null

  const save = (patch: Partial<SubagentSettings>) => {
    const next = { ...current, ...patch }
    setState((s) => s && { ...s, pending: next })
    // 앞선 저장이 늦게 끝나도 새로 쓴 글을 덮지 않는다.
    run(window.wwg.setSubagentSettings(next).then(
      (saved) => setState((s) => s?.pending ? { saved, pending: s.pending === next ? null : s.pending } : s),
      (err) => {
        setState((s) => s?.pending === next ? { ...s, pending: null } : s)
        throw err
      },
    ))
  }

  return (
    <>
      <p className="none">변경하면 바로 저장됩니다. 새 Claude Code 세션부터 적용되며, 열려 있는 세션은 다음에 프로세스를 시작할 때 적용됩니다.</p>
      <div className="provider-form">
        <div className="subagent-fields">
          <label>
            <span>맡기는 정도</span>
            <select value={current.mode} onChange={(e) => save({ mode: e.target.value as SubagentSettings['mode'] })}>
              <option value="off">쓰지 않기</option>
              <option value="request">요청할 때만</option>
              <option value="active">적극적으로</option>
            </select>
          </label>
          <label>
            <span>한 번에 돌릴 수</span>
            <select value={current.limit} onChange={(e) => save({ limit: Number(e.target.value) })}>
              {SUBAGENT_LIMITS.map((n) => <option key={n} value={n}>{n}개</option>)}
            </select>
          </label>
        </div>
        <small>‘적극적으로’를 고르면 Claude Code에 독립된 일을 여러 CLI에 나눠 맡기고 결과를 직접 확인하도록 지시합니다. 세션별 한도를 넘는 작업은 자리가 날 때까지 기다립니다.</small>
        <small>맡길 일은 {MAX_ROLE_LENGTH}자까지 적을 수 있습니다. 모델을 비우면 해당 CLI의 기본 모델을 씁니다.</small>
        {agents.filter((a) => a.id !== CLAUDE).map(({ id, name, subagent }) => {
          const row = subagentChoice(current, id)
          const change = (patch: Partial<SubagentChoice>) => save({ agents: { ...current.agents, [id]: { ...row, ...patch } } })
          return (
            <section className="subagent-row" key={id} aria-label={name}>
              <label className="check">
                <input type="checkbox" checked={row.enabled ?? subagent ?? false} onChange={(e) => change({ enabled: e.target.checked })} />
                <strong>{name}</strong> 하위 에이전트로 쓰기
              </label>
              <div className="subagent-fields">
                <label>
                  <span>맡길 일</span>
                  <input type="text" aria-label={`${name} 맡길 일`} placeholder="코드 검토" maxLength={MAX_ROLE_LENGTH} value={row.role} onChange={(e) => change({ role: e.target.value })} />
                </label>
                <label>
                  <span>모델</span>
                  <input type="text" aria-label={`${name} 모델`} placeholder="기본 모델" value={row.model} onChange={(e) => change({ model: e.target.value })} />
                </label>
              </div>
            </section>
          )
        })}
      </div>
    </>
  )
}
