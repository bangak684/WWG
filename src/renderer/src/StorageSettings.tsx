import { useEffect, useState } from 'react'
import type { RecordGroup, StorageAction, StorageState } from '../../shared/storage'
import { errorText } from './chatLogic'
import { restoreDrafts } from './draftShelf'

const labels = {
  drafts: ['초안과 전송 대기 글', '텍스트만 자동 저장하고 마지막 저장 후 7일이 지나면 정리합니다. 첨부 원본은 제외하고 인식한 API 키는 저장본에서 가립니다.'],
  turns: ['파일 복원 지점과 대화 보조 기록', '세션당 최근 30개 복원 지점을 보관합니다. CLI가 대화를 복원하지 못할 때 쓸 텍스트와 분기 내용까지 합쳐 최대 256MB입니다.'],
} as const

export function StorageSettings() {
  const [state, setState] = useState<StorageState>()
  const [busy, setBusy] = useState<RecordGroup>()
  const [error, fail] = useState('')
  const [result, notify] = useState('')
  const reload = () => window.wwg.storageState().then(setState, e => fail(errorText(e)))
  useEffect(() => { void reload() }, [])
  async function change(group: RecordGroup, action: StorageAction) {
    setBusy(group)
    fail('')
    notify('')
    try {
      const moved = await window.wwg.changeStorage(group, action)
      if (moved) {
        if (group === 'drafts') await restoreDrafts(true)
        const hint = group === 'turns' ? '해당 대화를 다시 열면 적용됩니다.' : '복구한 글은 작업함에서 확인하세요.'
        notify(`이동 ${moved.moved}개 · 중복 ${moved.skipped}개 · 실패 ${moved.failed}개. ${moved.moved ? hint : '옮기지 못한 원본은 그대로 남아 있습니다.'}`)
      }
    } catch (e) { fail(errorText(e)) }
    finally { await reload(); setBusy(undefined) }
  }
  return <>
    <p className="none">기본 설정에서는 이 Mac에 기록을 암호화 없이 저장합니다. 같은 계정으로 실행하는 프로그램이나 전체 접근 권한을 가진 CLI가 읽을 수 있습니다.</p>
    {!state && !error && <p role="status">저장 설정을 확인하고 있습니다.</p>}
    {state && (['drafts', 'turns'] as const).map(group => {
      const item = state[group]
      const [title, description] = labels[group]
      return <fieldset key={group} className="form multi-form storage-group" disabled={!!busy}>
        <div className="limits-head"><h2>{title}</h2><span>{busy === group ? '처리 중…' : item.incomplete ? '변환 미완료' : item.encrypted ? '암호화' : '평문'}</span></div>
        <small>{description}</small>
        <label className="check">
          <input type="checkbox" aria-label={title + ' 암호화'} checked={item.encrypted} onChange={e => void change(group, e.target.checked)} />
          macOS 키체인으로 암호화
        </label>
        {item.incomplete && <div><button className="button" onClick={() => void change(group, item.encrypted)}>현재 설정으로 변환 마치기</button></div>}
        {item.legacy > 0 && <div>
          <button className="button" onClick={() => void change(group, 'import')}>이전 암호화 기록 {item.legacy}개 옮기기</button>
          <small> 키체인을 한 번 열어 현재 저장 방식으로 옮깁니다. 새 기록과 겹치면 이전 원본을 남깁니다.</small>
        </div>}
      </fieldset>
    })}
    {error && <p className="notice" role="alert">{error}</p>}
    {result && <p className="none" role="status">{result}</p>}
    <p className="none">암호화 설정을 바꾸면 현재 저장된 기록도 함께 변환합니다. 각 CLI의 대화 원본과 로그인, 병렬 작업 기록에는 적용되지 않습니다.</p>
    <p className="none">연결 키는 하네스 관리 → 계정 및 API 키에서 관리합니다. 파일 복원 지점 기록은 설정 → 여러 세션에서 끌 수 있습니다.</p>
  </>
}
