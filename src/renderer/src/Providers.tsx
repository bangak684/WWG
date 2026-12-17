import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { FIELD_LABEL, KINDS, kindLabel, LOGIN_PROVIDER, type Field, type ProviderInput, type ProviderKind, type ProviderState, type ProviderView } from '../../shared/providers'
import { commandText, type AgentInput, type AgentSettings } from '../../shared/agents'
import type { AgentChoice } from '../../shared/types'
import { Copy } from './Copy'
import { checkConnection, type ConnectionResult } from './cli'
import { errorText } from './chatLogic'
import { ConfirmButton } from './ConfirmButton'

type Kind = Exclude<ProviderKind, 'login'>
type Draft = { id?: string; name: string; kind: Kind; values: Partial<Record<Exclude<Field, 'secret'>, string>>; secret: string; clearSecret: boolean; hadSecret: boolean }

const PLACEHOLDER: Partial<Record<Field, string>> = {
  baseUrl: 'https://openrouter.ai/api',
  region: 'us-east-1',
  projectId: 'my-gcp-project',
  model: '비우면 기본 모델',
  smallModel: '비우면 기본값',
}

const emptyDraft = (): Draft => ({ name: '', kind: 'anthropic', values: {}, secret: '', clearSecret: false, hadSecret: false })
const fromView = (p: ProviderView): Draft => ({
  id: p.id,
  name: p.name,
  kind: p.kind as Kind,
  values: { baseUrl: p.baseUrl, region: p.region, profile: p.profile, projectId: p.projectId, model: p.model, smallModel: p.smallModel },
  secret: '',
  clearSecret: false,
  hadSecret: p.hasSecret,
})

// 저장할 때 보내는 값. 비운 키 칸은 '그대로 두기'다
export function toInput(d: Draft): ProviderInput {
  const spec = KINDS[d.kind]
  const input: ProviderInput = { name: d.name, kind: d.kind }
  if (d.id) input.id = d.id
  for (const f of [...spec.required, ...spec.optional]) {
    if (f === 'secret') continue
    const v = d.values[f]?.trim()
    if (v) input[f] = v
  }
  if (d.secret.trim()) input.secret = d.secret
  else if (d.clearSecret) input.secret = null
  return input
}

function Form({ draft, secretsAvailable, onSave, onCancel }: { draft: Draft; secretsAvailable: boolean; onSave: (d: Draft) => Promise<void>; onCancel: () => void }) {
  const [d, setD] = useState(draft)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const spec = KINDS[d.kind]
  const fields = [...spec.required, ...spec.optional]
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setBusy(true)
    onSave(d).catch((err) => setError(errorText(err))).finally(() => setBusy(false))
  }
  return (
    <form className="form" onSubmit={submit}>
      <label>
        <span>이름</span>
        <input type="text" value={d.name} maxLength={60} required onChange={(e) => setD({ ...d, name: e.target.value })} />
      </label>
      <label>
        <span>종류</span>
        <select value={d.kind} disabled={d.id !== undefined} onChange={(e) => setD({ ...d, kind: e.target.value as Kind })}>
          {(Object.keys(KINDS) as Kind[]).map((k) => <option key={k} value={k}>{KINDS[k].label}</option>)}
        </select>
      </label>
      {fields.map((f) => {
        const required = spec.required.includes(f)
        if (f !== 'secret') {
          return (
            <label key={f}>
              <span>{FIELD_LABEL[f]}{required ? '' : ' (선택)'}</span>
              <input type="text" value={d.values[f] ?? ''} required={required} placeholder={PLACEHOLDER[f]} spellCheck={false} onChange={(e) => setD({ ...d, values: { ...d.values, [f]: e.target.value } })} />
            </label>
          )
        }
        return (
          <label key={f}>
            <span>{spec.secretLabel ?? FIELD_LABEL.secret}{required ? '' : ' (선택)'}</span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              disabled={!secretsAvailable}
              value={d.secret}
              required={required && !d.hadSecret}
              placeholder={d.hadSecret ? '저장됨. 바꿀 때만 새로 넣으세요' : ''}
              onChange={(e) => setD({ ...d, secret: e.target.value, clearSecret: false })}
            />
            {d.hadSecret && !required && (
              <span className="check">
                <input type="checkbox" checked={d.clearSecret} onChange={(e) => setD({ ...d, clearSecret: e.target.checked, secret: '' })} /> 저장된 키 지우기
              </span>
            )}
          </label>
        )
      })}
      {!secretsAvailable && fields.includes('secret') && <p className="none">이 Mac의 키체인을 쓸 수 없어 키를 저장할 수 없습니다.</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" className="button" onClick={onCancel}>취소</button>
        <button type="submit" className="button button-primary" disabled={busy}>저장</button>
      </div>
    </form>
  )
}

export function ProviderSettings({ state, onChange }: { state: ProviderState; onChange: (s: ProviderState) => void }) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const save = async (d: Draft) => {
    onChange(await window.wwg.saveProvider(toInput(d)))
    setDraft(null)
  }
  const remove = (p: ProviderView) => {
    setError(null)
    window.wwg.removeProvider(p.id).then(onChange, (err) => setError(errorText(err)))
  }
  return (
    <>
      <p className="none">Claude Code가 모델을 부르는 연결입니다. 키는 키체인으로 암호화해 이 Mac에만 둡니다.</p>
      <ul className="item-list">
        {state.providers.map((p) => (
          <li key={p.id}>
            <span className="item-name">{p.name}</span>
            <span className="item-meta">{kindLabel(p.kind)}{p.hasSecret ? ' · 키 있음' : ''}</span>
            {p.id !== LOGIN_PROVIDER && (
              <>
                <button className="button" onClick={() => setDraft(fromView(p))}>편집</button>
                <ConfirmButton label={`${p.name} 삭제`} title="저장된 키도 함께 지웁니다." onConfirm={() => remove(p)}>삭제</ConfirmButton>
              </>
            )}
          </li>
        ))}
      </ul>
      {error && <p className="notice" role="alert">{error}</p>}
      {draft ? (
        <Form key={draft.id ?? 'new'} draft={draft} secretsAvailable={state.secretsAvailable} onSave={save} onCancel={() => setDraft(null)} />
      ) : (
        <button className="quiet" onClick={() => setDraft(emptyDraft())}>+ Claude Code 연결 추가</button>
      )}
    </>
  )
}

function CliForm({ initial, onSave, onCancel }: { initial?: AgentSettings; onSave: (input: AgentInput) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(initial?.name ?? '')
  const [command, setCommand] = useState(initial?.command ?? '')
  const [args, setArgs] = useState(initial?.args.join('\n') ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError('')
    setBusy(true)
    onSave({ id: initial?.id, name, command, args: args ? args.split('\n') : [] })
      .catch((err) => setError(errorText(err))).finally(() => setBusy(false))
  }
  return (
    <form className="form" onSubmit={submit}>
      <label>
        <span>이름</span>
        <input type="text" value={name} maxLength={60} required autoFocus onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        <span>명령</span>
        <input type="text" value={command} maxLength={200} required placeholder="gemini" spellCheck={false} onChange={(e) => setCommand(e.target.value)} />
      </label>
      <label>
        <span>인자 (한 줄에 하나, 최대 32개)</span>
        <textarea rows={3} value={args} placeholder="--experimental-acp" spellCheck={false} onChange={(e) => setArgs(e.target.value)} />
      </label>
      <small>표준 입출력으로 ACP를 지원하는 CLI만 연결할 수 있습니다. 인자는 한 줄에 500자까지 적을 수 있습니다.</small>
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" className="button" disabled={busy} onClick={onCancel}>취소</button>
        <button type="submit" className="button button-primary" disabled={busy || !name.trim() || !command.trim()}>저장</button>
      </div>
    </form>
  )
}

function CliRow({ cli, onToggle, onEdit, onRemove }: { cli: AgentSettings; onToggle: (enabled: boolean) => void; onEdit: () => void; onRemove: () => void }) {
  const [result, setResult] = useState<ConnectionResult | null>(null)
  const [busy, setBusy] = useState(false)
  const check = async () => {
    setBusy(true)
    setResult(null)
    setResult(await checkConnection(cli, window.wwg.cliModels))
    setBusy(false)
  }
  return (
    <li aria-label={cli.name}>
      <div className="cli-description">
        <strong className="item-name">{cli.name}</strong>
        <span className="item-meta">{cli.installed ? '설치됨' : `명령을 찾을 수 없음(${cli.command})`}</span>
        <code className="item-meta">{commandText(cli)}</code>
      </div>
      <label className="check">
        <input type="checkbox" aria-label={`${cli.name} 쓰기`} checked={cli.enabled} onChange={(e) => onToggle(e.target.checked)} /> 쓰기
      </label>
      <button type="button" className="button" disabled={busy} onClick={check}>{busy ? '확인 중…' : '연결 확인'}</button>
      {!cli.preset && (
        <>
          <button type="button" className="button" onClick={onEdit}>고치기</button>
          <ConfirmButton label={`${cli.name} 지우기`} title="WWG 목록에서만 지웁니다. CLI의 기록은 남습니다." onConfirm={onRemove}>지우기</ConfirmButton>
        </>
      )}
      {result && (
        <div role="status" className={`cli-result notice notice-bar ${result.failed ? 'notice-error' : result.login ? 'notice-info' : 'notice-success'}`}>
          {result.text}
          {result.login && <div><code>{result.login}</code> <Copy text={() => result.login!} /></div>}
        </div>
      )}
    </li>
  )
}

export function OtherClis({ onAgents, onRemoved, run }: { onAgents: (choices: AgentChoice[]) => void; onRemoved: () => void; run: (work: Promise<unknown>) => void }) {
  const [rows, setRows] = useState<AgentSettings[]>([])
  const [draft, setDraft] = useState<AgentSettings | 'new' | null>(null)
  const refresh = useCallback(async () => {
    setRows(await window.wwg.agentSettings())
    onAgents(await window.wwg.agents())
  }, [onAgents])
  useEffect(() => { run(refresh()) }, [refresh, run])
  const save = async (input: AgentInput) => {
    if (!await window.wwg.saveAgent(input)) return
    setDraft(null)
    await refresh()
  }
  const remove = async (id: string) => {
    await window.wwg.removeAgent(id)
    if (draft && draft !== 'new' && draft.id === id) setDraft(null)
    onRemoved()
    await refresh()
  }
  return (
    <section className="other-clis" aria-label="다른 CLI">
      <div className="model-tools">
        <h2>다른 CLI</h2>
        <button className="button" onClick={() => run(refresh())}>다시 확인</button>
      </div>
      <p className="none">설치된 CLI는 처음에 ‘쓰기’가 켜집니다. 꺼도 지난 세션을 이어 할 수 있습니다.</p>
      <p className="none">‘연결 확인’을 누르면 CLI에 빈 세션이 남을 수 있습니다.</p>
      <ul className="item-list">
        {rows.map((cli) => (
          <CliRow key={JSON.stringify([cli.id, cli.command, cli.args])} cli={cli}
            onToggle={(enabled) => run(window.wwg.setAgentEnabled(cli.id, enabled).then(refresh))}
            onEdit={() => setDraft(cli)} onRemove={() => run(remove(cli.id))} />
        ))}
      </ul>
      {draft ? (
        <CliForm key={draft === 'new' ? '' : draft.id} initial={draft === 'new' ? undefined : draft} onSave={save} onCancel={() => setDraft(null)} />
      ) : (
        <button className="quiet" onClick={() => setDraft('new')}>+ CLI 더하기</button>
      )}
    </section>
  )
}
