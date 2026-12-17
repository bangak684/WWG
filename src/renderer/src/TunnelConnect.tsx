import { useRef, useState } from 'react'
import type { DeskAction, DeskSnapshot } from '../../shared/desk'
import { TUNNEL_KEY_LIMIT, validOrganization, validRuntimeKey, validTunnelId } from '../../shared/tunnel'

type Props = {
  value: DeskSnapshot['bridge']
  busy: boolean
  act: (action: DeskAction) => Promise<DeskSnapshot | undefined>
}

export function TunnelConnect({ value, busy, act }: Props) {
  const savedId = value.savedTunnel
  const [tunnel, setTunnel] = useState(savedId ?? '')
  const [mode, setMode] = useState<'saved' | 'input' | 'file'>(savedId ? 'saved' : 'input')
  const [org, setOrg] = useState(value.savedOrganization ?? '')
  const organization = org.trim()
  const orgInvalid = !!organization && !validOrganization(organization)
  const [remember, setRemember] = useState(true)
  const [confirmForget, setConfirmForget] = useState(false)
  const saved = mode === 'saved' && !!savedId
  const file = mode === 'file'
  const [keyState, setKeyState] = useState<'empty' | 'invalid' | 'ready'>('empty')
  const [revision, setRevision] = useState(0)
  const keyField = useRef<HTMLInputElement>(null)
  const id = saved ? savedId : tunnel.trim()
  const valid = validTunnelId(id)
  const running = value.tunnel === 'running' || value.tunnel === 'starting'
  const ready = !busy && !running && !orgInvalid && valid && (saved || file || keyState === 'ready')

  // 원문은 입력 요소에서만 읽는다. 실행·전환 시 요소까지 교체해 실행 취소로 다시 나타나지 않게 한다.
  const resetKey = () => {
    if (keyField.current) keyField.current.value = ''
    setKeyState('empty')
    setRevision((n) => n + 1)
  }
  const start = () => {
    if (!ready) return
    if (saved) {
      void act({ type: 'tunnelSaved', id, organization })
      return
    }
    if (file) {
      void act({ type: 'tunnel', id, organization })
      return
    }
    const apiKey = keyField.current?.value.trim() ?? ''
    if (!validRuntimeKey(apiKey)) { setKeyState('invalid'); return }
    resetKey()
    void act({ type: 'tunnel', id, apiKey, remember, organization })
  }
  const stored = savedId && <div className="tunnel-start">
    <small>{confirmForget ? '저장된 키와 ID를 삭제할까요? 현재 연결은 유지됩니다.' : '이 Mac에 저장된 터널 · …' + savedId.slice(-6)}</small>
    {confirmForget && <button type="button" className="button" disabled={busy} onClick={() => setConfirmForget(false)}>취소</button>}
    <button type="button" className="button" disabled={busy} onClick={async () => {
      if (!confirmForget) { setConfirmForget(true); return }
      if (await act({ type: 'tunnelForget', id: savedId })) {
        setConfirmForget(false)
        if (saved) { setMode('input'); setTunnel(''); setOrg('') }
      }
    }}>{confirmForget ? '삭제 확인' : '저장된 키 삭제'}</button>
  </div>
  if (running) return <div role="status" className="tunnel-state">
    {value.tunnel === 'starting' ? '터널을 시작하고 있습니다.' :
      '터널 프로세스 실행 중 · 실제 수신 여부는 Dot이 작업을 조회하면 표시됩니다.'}
    {stored}
  </div>
  return <form className="tunnel-form" autoComplete="off" onSubmit={(e) => { e.preventDefault(); start() }}>
    <p><a href="https://platform.openai.com/settings/organization/tunnels" target="_blank" rel="noreferrer">터널 관리</a>에서 ID를 복사하고 Tunnels 읽기·사용 권한이 있는 <a href="https://platform.openai.com/settings/organization/api-keys" target="_blank" rel="noreferrer">런타임 API 키</a>를 사용하세요.</p>
    {stored}
    <label className="desk-field">터널 ID
      <input aria-label="터널 ID" placeholder="tunnel_…" value={saved ? savedId : tunnel} onChange={(e) => {
          setTunnel(e.target.value)
          if (id === savedId && e.target.value.trim() !== id) setOrg('')
        }}
        disabled={busy || saved} autoComplete="off" spellCheck={false} autoCapitalize="none" autoCorrect="off" maxLength={200}
        aria-invalid={!!id && !valid} aria-describedby={id && !valid ? 'tunnel-id-error' : undefined} />
    </label>
    {!!id && !valid && <small id="tunnel-id-error" className="tunnel-hint">tunnel_ 뒤에 영문 소문자 또는 숫자 32자리가 필요합니다.</small>}
    <label className="desk-field">조직 ID (선택)
      <input aria-label="조직 ID" placeholder="org-…" value={org} onChange={(e) => setOrg(e.target.value)}
        disabled={busy} autoComplete="off" spellCheck={false} autoCapitalize="none" autoCorrect="off" maxLength={200}
        aria-invalid={orgInvalid} aria-describedby="tunnel-org-help" />
    </label>
    <small id="tunnel-org-help" className={orgInvalid ? 'tunnel-hint' : undefined}>
      {orgInvalid ? 'org-로 시작하는 조직 ID를 확인하세요.' : <>조직 확인 오류가 나면 <a href="https://platform.openai.com/settings/organization/general" target="_blank" rel="noreferrer">OpenAI 조직 설정</a>에서 해당 터널의 Organization ID를 복사하세요.</>}
    </small>
    <div className="tunnel-mode">
      <strong id="tunnel-key-title">런타임 API 키</strong>
      <div role="group" aria-label="키 입력 방식">
        {savedId && <button type="button" disabled={busy} aria-pressed={saved} onClick={() => { resetKey(); setOrg(value.savedOrganization ?? ''); setMode('saved') }}>저장된 키</button>}
        <button type="button" disabled={busy} aria-pressed={!saved && !file} onClick={() => { if (file || saved) { resetKey(); setMode('input') } }}>직접 입력</button>
        <button type="button" disabled={busy} aria-pressed={file} onClick={() => { if (!file) { resetKey(); setMode('file') } }}>키 파일</button>
      </div>
    </div>
    {!file && !saved && <input key={revision} ref={keyField} type="password" aria-labelledby="tunnel-key-title" aria-describedby="tunnel-key-note"
      aria-invalid={keyState === 'invalid'} placeholder="API 키를 붙여 넣으세요" spellCheck={false} autoCapitalize="none" autoCorrect="off"
      autoComplete="off" disabled={busy} maxLength={TUNNEL_KEY_LIMIT + 1}
      onPaste={(e) => {
        if (!validRuntimeKey(e.clipboardData.getData('text').trim())) {
          e.preventDefault()
          e.currentTarget.value = ''
          setKeyState('invalid')
        }
      }}
      onChange={(e) => {
        const key = e.target.value.trim()
        setKeyState(!key ? 'empty' : validRuntimeKey(key) ? 'ready' : 'invalid')
      }} />}
    {!file && !saved && <label className="tunnel-remember">
      <input type="checkbox" checked={remember} disabled={busy} onChange={(e) => setRemember(e.target.checked)} />
      이 Mac에서 터널 ID, 조직 ID와 키 기억
    </label>}
    <div className="tunnel-start">
      <small id="tunnel-key-note" className={keyState === 'invalid' ? 'tunnel-hint' : undefined}>
        {saved ? '연결하면 이 터널의 조직 ID도 함께 기억합니다.' : file ? '키가 담긴 텍스트 파일을 선택하면 터널을 시작합니다.' : keyState === 'invalid'
          ? '공백이나 줄바꿈이 없는 API 키 하나를 입력하세요.' : remember
          ? '키는 macOS 키체인으로 암호화합니다.' + (savedId ? ' 실행하면 기존 저장 정보를 교체합니다.' : '')
          : '입력한 키는 이번 실행에만 사용합니다.'}
      </small>
      <button className="button button-primary" type="submit" disabled={!ready}>
        {busy ? '처리 중…' : saved ? '저장된 키로 연결' : file ? '키 파일 선택 및 실행' : value.url ? '터널 시작' : 'Dot 연결 및 터널 시작'}
      </button>
    </div>
    {value.issue && <small role="alert" className="tunnel-hint">{value.issue}</small>}
  </form>
}
