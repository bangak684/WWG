import { useEffect, useRef, useState, type ReactNode } from 'react'
import { LOGIN_PROVIDER, type ProviderState } from '../../shared/providers'
import type { Look } from '../../shared/themes'
import type { MultiSettings } from '../../shared/multi'
import type { AgentChoice, LibraryItem, SessionMeta } from '../../shared/types'
import { ArchiveList } from './Archive'
import { CompactSettingsForm } from './Compact'
import { Library } from './Library'
import { LookPicker } from './Look'
import { ModelSettingsForm, type ModelFormProps } from './ModelSettingsForm'
import { MultiSettingsForm } from './Multi'
import { OtherClis, ProviderSettings } from './Providers'
import { Recover } from './Recover'
import { SubagentSettingsForm } from './Subagents'
import { KEYS } from './shortcuts'
import { UsageReportView } from './Usage'

const SECTIONS = [['look', '모양'], ['providers', '사용 CLI'], ['models', '모델'], ['folders', '폴더'], ['multi', '여러 세션'], ['subagents', '하위 에이전트'], ['library', '스킬·플러그인'], ['archive', '보관함'], ['compact', '자동 압축'], ['usage', '사용량'], ['keys', '단축키']] as const
export type Section = (typeof SECTIONS)[number][0]
let lastSection: Section = 'look' // 다시 열면 보던 구획부터 보인다

export function Gear() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" aria-hidden="true">
      {/* 굵은 점선 고리가 톱니가 된다 */}
      <circle cx="12" cy="12" r="8.6" strokeWidth="3" strokeDasharray="3.38 3.38" />
      <circle cx="12" cy="12" r="6.6" strokeWidth="1.8" />
      <circle cx="12" cy="12" r="2.6" strokeWidth="1.8" />
    </svg>
  )
}

type Props = {
  look: Look
  onLook: (look: Look) => void
  agents: AgentChoice[]
  onAgents: (agents: AgentChoice[]) => void
  providers: ProviderState
  onProviders: (s: ProviderState) => void
  workspaces: string[]
  onAddWorkspace: () => void
  onRemoveWorkspace: (dir: string) => void
  onFolderProvider: (dir: string, id: string) => void
  library: LibraryItem[]
  onInstallLibrary: () => void
  onRemoveLibrary: (name: string) => void
  onSessionsChanged: () => void // 보관함에서 되살리거나 지웠다
  models: ModelFormProps
  multi: MultiSettings
  savingMulti: boolean
  archivePreview: (days: number) => SessionMeta[] | null
  onMulti: (next: MultiSettings, confirmed?: Set<string>) => void
  start?: Section // 이 구획부터 보인다. 없으면 지난번에 보던 구획
  notice: ReactNode
  run: (work: Promise<unknown>) => void
  onClose: () => void
}

// 설정 화면. 창 전체를 덮고, 왼쪽에서 구획을 고른다. 모달 대화 상자라 Esc로 돌아가고 뒤의 화면은 그대로 남는다
export function Settings({ look, onLook, agents, onAgents, providers, onProviders, workspaces, onAddWorkspace, onRemoveWorkspace, onFolderProvider, library, onInstallLibrary, onRemoveLibrary, onSessionsChanged, models, multi, savingMulti, archivePreview, onMulti, start, notice, run, onClose }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const [section, setSection] = useState<Section>(start ?? lastSection)
  lastSection = section
  useEffect(() => {
    box.current?.showModal()
  }, [])
  return (
    <dialog ref={box} className="settings" aria-label="설정" onClose={onClose}>
      <nav className="settings-nav" aria-label="설정 구획">
        <div className="drag" />
        <button className="quiet settings-back" onClick={() => box.current?.close()}>돌아가기<kbd>esc</kbd></button>
        {SECTIONS.map(([id, name]) => (
          <button key={id} className="row" aria-current={section === id ? 'true' : undefined} onClick={() => setSection(id)}>{name}</button>
        ))}
      </nav>
      <div className="settings-body">
        <div className="settings-page">
          <h1>{SECTIONS.find(([id]) => id === section)?.[1]}</h1>
          {notice}
          {section === 'look' && <LookPicker look={look} onChange={onLook} />}
          {section === 'providers' && (
            <>
              <ProviderSettings state={providers} onChange={onProviders} />
              <OtherClis onAgents={onAgents} onRemoved={onSessionsChanged} run={run} />
            </>
          )}
          {section === 'models' && <ModelSettingsForm {...models} />}
          {section === 'folders' && (
            <>
              <p className="none">세션을 여는 폴더입니다. 목록에서 빼도 폴더와 세션 기록은 지우지 않습니다.</p>
              <ul className="item-list">
                {workspaces.map((dir) => {
                  const name = dir.split('/').filter(Boolean).at(-1) ?? dir
                  return (
                    <li key={dir}>
                      <span className="item-name">{name}</span>
                      <span className="item-meta" title={dir}>{dir}</span>
                      {providers.providers.length > 1 && (
                        <select className="settings-select" aria-label={`${name}의 기본 사용 CLI`} title="이 폴더에서 새로 여는 Claude Code 세션의 연결" value={providers.folders[dir] ?? LOGIN_PROVIDER} onChange={(e) => onFolderProvider(dir, e.target.value)}>
                          {providers.providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </select>
                      )}
                      <button className="button" aria-label={`${name} 폴더를 목록에서 빼기`} onClick={() => onRemoveWorkspace(dir)}>빼기</button>
                    </li>
                  )
                })}
              </ul>
              <button className="quiet" onClick={onAddWorkspace}>+ 폴더 추가</button>
            </>
          )}
          {section === 'multi' && <MultiSettingsForm settings={multi} saving={savingMulti} preview={archivePreview} onChange={onMulti} />}
          {section === 'subagents' && (
            <Recover title="하위 에이전트 설정을 그리지 못했습니다">
              <SubagentSettingsForm agents={agents} run={run} />
            </Recover>
          )}
          {section === 'library' && <Library items={library} onInstall={onInstallLibrary} onRemove={onRemoveLibrary} />}
          {section === 'archive' && <ArchiveList onChanged={onSessionsChanged} />}
          {section === 'compact' && <CompactSettingsForm />}
          {section === 'usage' && <UsageReportView clis={[...providers.providers, ...agents]} />}
          {section === 'keys' && (
            <dl className="keys">
              {KEYS.map(([keys, does]) => <div key={keys}><dt><kbd>{keys}</kbd></dt><dd>{does}</dd></div>)}
            </dl>
          )}
        </div>
      </div>
    </dialog>
  )
}
