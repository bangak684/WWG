import { useState, type FormEvent } from 'react'
import { FIELD_LABEL, KINDS, kindLabel, LOGIN_PROVIDER, type Field, type ProviderInput, type ProviderKind, type ProviderState, type ProviderView } from '../../shared/providers'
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
    <form className="provider-form" onSubmit={submit}>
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
      <div className="provider-actions">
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
      <p className="none">Claude Code가 모델을 부르는 연결입니다. 키는 키체인으로 암호화해 이 Mac에만 둡니다. Codex, OpenCode 같은 다른 CLI는 각자의 로그인을 쓰며, 세션을 연 뒤 오른쪽 "정보"의 "사용 CLI"에서 고릅니다.</p>
      <ul className="provider-list">
        {state.providers.map((p) => (
          <li key={p.id}>
            <span className="provider-name">{p.name}</span>
            <span className="provider-kind">{kindLabel(p.kind)}{p.hasSecret ? ' · 키 있음' : ''}</span>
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
        <button className="quiet" onClick={() => setDraft(emptyDraft())}>+ 사용 CLI 추가</button>
      )}
    </>
  )
}
