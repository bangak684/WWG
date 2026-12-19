import { useState } from 'react'
import type { SessionMeta } from '../../shared/types'
import { needsArchiveConfirmation } from './store'
import { ARCHIVE_DAYS } from '../../shared/archive'
import { ARCHIVE_STEPS, type MultiSettings, type NotifyLevel, type SleepMode } from '../../shared/multi'

export function MultiSettingsForm({ settings, saving, preview, onChange }: { settings: MultiSettings; saving: boolean; preview: (days: number) => SessionMeta[] | null; onChange: (next: MultiSettings, confirmed?: Set<string>) => void }) {
  const [days, setDays] = useState<number | null>(null)
  const targets = days === null ? null : preview(days)
  const set = (patch: Partial<MultiSettings>) => onChange({ ...settings, ...patch })
  return (
    <>
      <p className="none">세션 여러 개를 함께 돌릴 때 쓰는 설정입니다.</p>
      <fieldset className="form multi-form" disabled={saving}>
        <label>
          <span>작업 중 잠자기 방지</span>
          <select aria-label="작업 중 잠자기 방지" value={settings.sleepMode ?? 'system'} onChange={(e) => set({ sleepMode: e.target.value as SleepMode })}>
            <option value="system">Mac만 깨어 있기 (화면 절전 허용)</option>
            <option value="display">화면도 계속 켜기</option>
            <option value="off">끄기</option>
          </select>
          <small>작업이나 하위 에이전트가 실행될 때만 적용합니다. 모두 승인·답변을 기다리거나 작업을 마치면 Mac의 절전 설정을 따릅니다.</small>
        </label>
        <label>
          <span>알림</span>
          <select value={settings.notify} onChange={(e) => set({ notify: e.target.value as NotifyLevel })}>
            <option value="all">확인이 필요할 때와 끝났을 때</option>
            <option value="requests">확인이 필요할 때만 (승인·질문·오류)</option>
            <option value="off">끄기</option>
          </select>
          <small>창을 보고 있지 않을 때 macOS 알림으로 알립니다. 알림을 누르면 그 세션이 열립니다.</small>
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.groups} onChange={(e) => set({ groups: e.target.checked })} />
          "확인 필요"와 "작업 중" 묶음을 목록 맨 위에 보이기
        </label>
        <small>승인·질문을 기다리거나 보지 않은 결과가 있는 세션, 실행 중인 세션을 폴더와 상관없이 위에 모읍니다. 해당하는 세션이 없으면 묶음도 보이지 않습니다.</small>
        <label className="check">
          <input type="checkbox" checked={settings.worktree} onChange={(e) => set({ worktree: e.target.checked })} />
          새 세션을 기본으로 워크트리에서 열기
        </label>
        <small>세션마다 새 브랜치의 git 워크트리를 만들어, 같은 폴더에서 여러 세션을 돌려도 파일이 겹치지 않습니다. 폴더의 "워크트리" 칸으로 그때그때 바꿀 수 있고, git 저장소가 아닌 폴더에서는 칸을 꺼야 열립니다.</small>
        <label className="check">
          <input type="checkbox" checked={settings.fileCheckpoints !== false} onChange={(e) => set({ fileCheckpoints: e.target.checked })} />
          질문마다 파일 복원 지점 남기기
        </label>
        <small>로컬 주 대화에서 전송 전후의 텍스트 파일을 비교해 변경 전 내용을 이 Mac에 저장합니다. 암호화는 데이터 보관에서 설정합니다. 큰 프로젝트에서 전송이 느리면 끌 수 있습니다. 설정을 끄면 다음 질문부터 파일을 읽지 않습니다.</small>
        <label>
          <span>쓰지 않는 세션 자동 보관</span>
          <select value={days ?? settings.archiveDays ?? ''} onChange={(e) => {
            const next = e.target.value ? Number(e.target.value) : null
            if (needsArchiveConfirmation(settings.archiveDays, next)) setDays(next)
            else {
              setDays(null)
              if (next !== settings.archiveDays) set({ archiveDays: next })
            }
          }}>
            <option value="">끄기</option>
            {/* 전에 다른 값으로 저장해 둔 것도 그대로 보여 준다 */}
            {settings.archiveDays !== null && !ARCHIVE_STEPS.includes(settings.archiveDays) && <option value={settings.archiveDays}>{settings.archiveDays}일</option>}
            {ARCHIVE_STEPS.map((n) => <option key={n} value={n}>{n}일</option>)}
          </select>
          <small>이만큼 쓰지 않은 세션을 보관함으로 옮깁니다. 보관한 세션은 {ARCHIVE_DAYS}일 뒤 기록까지 지워지니, 남길 세션은 고정해 두세요. 고정한 세션과 열려 있는 세션은 옮기지 않습니다. 터미널의 Claude Code에서 만든 세션도 등록한 폴더의 것이면 함께 옮깁니다.</small>
        </label>
        {days !== null && (
          <section className="card" aria-label="자동 보관 확인">
            <h2 aria-live="polite">{targets ? `오래된 세션 ${targets.length}개를 보관합니다` : '세션 목록을 불러와야 대상 수를 확인할 수 있습니다.'}</h2>
            <span>{days}일 넘게 쓰지 않은 세션이 대상입니다. 보관한 기록은 {ARCHIVE_DAYS}일 뒤 영구 삭제됩니다.</span>
            {targets && targets.length > 0 && (
              <details>
                <summary>대상 보기</summary>
                <ul className="archive-targets">{targets.map((m) => <li key={m.sessionId}>{m.title} · {m.dir}</li>)}</ul>
              </details>
            )}
            <div className="form-actions">
              <button className="button" onClick={() => setDays(null)}>취소</button>
              <button className="button button-primary" disabled={!targets} onClick={() => {
                if (!targets) return
                onChange({ ...settings, archiveDays: days }, new Set(targets.map((m) => m.sessionId)))
                setDays(null)
              }}>자동 보관 시작</button>
            </div>
          </section>
        )}
      </fieldset>
    </>
  )
}
