import { ARCHIVE_DAYS } from '../../shared/archive'
import { ARCHIVE_STEPS, type MultiSettings, type NotifyLevel } from '../../shared/multi'

// 세션 여러 개를 함께 돌릴 때의 설정. 고르면 바로 적용한다
export function MultiSettingsForm({ settings, onChange }: { settings: MultiSettings; onChange: (next: MultiSettings) => void }) {
  const set = (patch: Partial<MultiSettings>) => onChange({ ...settings, ...patch })
  return (
    <>
      <p className="none">세션 여러 개를 함께 돌릴 때 쓰는 설정입니다. 고르면 바로 적용됩니다.</p>
      <div className="provider-form">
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
        <label>
          <span>쓰지 않는 세션 자동 보관</span>
          <select value={settings.archiveDays ?? ''} onChange={(e) => set({ archiveDays: e.target.value ? Number(e.target.value) : null })}>
            <option value="">끄기</option>
            {/* 전에 다른 값으로 저장해 둔 것도 그대로 보여 준다 */}
            {settings.archiveDays !== null && !ARCHIVE_STEPS.includes(settings.archiveDays) && <option value={settings.archiveDays}>{settings.archiveDays}일</option>}
            {ARCHIVE_STEPS.map((n) => <option key={n} value={n}>{n}일</option>)}
          </select>
          <small>이만큼 쓰지 않은 세션을 보관함으로 옮깁니다. 보관한 세션은 {ARCHIVE_DAYS}일 뒤 기록까지 지워지니, 남길 세션은 고정해 두세요. 고정한 세션과 열려 있는 세션은 옮기지 않습니다. 터미널의 Claude Code에서 만든 세션도 등록한 폴더의 것이면 함께 옮깁니다.</small>
        </label>
      </div>
    </>
  )
}
