import { useState, type FormEvent } from 'react'
import type { AgentInput } from '../../shared/agents'
import { errorText } from './chatLogic'

export function CliForm({ initial, onSave, onCancel }: { initial?: AgentInput; onSave: (input: AgentInput) => Promise<void>; onCancel: () => void }) {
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
        <textarea rows={3} value={args} placeholder="--acp" spellCheck={false} onChange={(e) => setArgs(e.target.value)} />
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
