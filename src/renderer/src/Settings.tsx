import { useEffect, useRef, useState, type ReactNode } from 'react'
import { LOGIN_PROVIDER, type ProviderState } from '../../shared/providers'
import type { Look } from '../../shared/themes'
import type { MultiSettings } from '../../shared/multi'
import type { AgentChoice, LibraryItem, SessionMeta } from '../../shared/types'
import type { AppUpdate } from '../../shared/app-update'
import { StorageSettings } from './StorageSettings'
import { AppUpdateSettings } from './AppUpdate'
import { ArchiveList } from './Archive'
import { CompactSettingsForm } from './Compact'
import { Diagnostics } from './Diagnostics'
import { Library } from './Library'
import { LookPicker } from './Look'
import { Glyph, Mark, type GlyphName } from './Mark'
import { ModelSettingsForm, type ModelFormProps } from './ModelSettingsForm'
import { MultiSettingsForm } from './Multi'
import { ProviderSettings } from './Providers'
import { CliManager } from './CliManager'
import { Recover } from './Recover'
import { ConnectionSettings } from './TaskDesk'
import type { DeskSnapshot } from '../../shared/desk'
import { RoleSettings } from './RoleSettings'
import { KEYS } from './shortcuts'
import { CoralSettings, UsageReportView } from './Usage'
import { useBackdropClose } from './useBackdropClose'

const SECTIONS = [['look', '모양'], ['providers', '하네스 관리'], ['desktop', 'ChatGPT 앱 연결'], ['models', '모델'], ['folders', '폴더'], ['multi', '여러 세션'], ['subagents', '하위 에이전트'], ['library', '스킬·플러그인'], ['storage', '데이터 보관'], ['archive', '보관함'], ['compact', '자동 압축'], ['usage', '사용량'], ['update', '앱 업데이트'], ['diagnostics', '오류 기록'], ['keys', '단축키']] as const
export type Section = (typeof SECTIONS)[number][0]
let lastSection: Section = 'look' // 다시 열면 보던 구획부터 보인다

const SECTION_ICON: Record<Section, GlyphName> = {
  look: 'palette',
  providers: 'terminal',
  desktop: 'chat',
  models: 'cpu',
  folders: 'folder',
  multi: 'layers',
  subagents: 'users',
  library: 'sliders',
  storage: 'folder',
  archive: 'archive',
  compact: 'compress',
  usage: 'bars',
  update: 'downloadCli',
  diagnostics: 'activity',
  keys: 'keyboard',
}

const SECTION_BREAK = new Set<Section>(['folders', 'usage'])

export function Gear() {
  return <Glyph name="gear" size={14} />
}

type Props = {
  update: AppUpdate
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
  desk?: DeskSnapshot
  onDeskData: (d: DeskSnapshot) => void
  start?: Section // 이 구획부터 보인다. 없으면 지난번에 보던 구획
  notice: ReactNode
  run: (work: Promise<unknown>) => void
  onClose: () => void
}

// 설정 화면. 창 전체를 덮고, 왼쪽에서 구획을 고른다. 모달 대화 상자라 Esc로 돌아가고 뒤의 화면은 그대로 남는다
export function Settings({ update, desk, onDeskData, look, onLook, agents, onAgents, providers, onProviders, workspaces, onAddWorkspace, onRemoveWorkspace, onFolderProvider, library, onInstallLibrary, onRemoveLibrary, onSessionsChanged, models, multi, savingMulti, archivePreview, onMulti, start, notice, run, onClose }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const backdrop = useBackdropClose()
  const [section, setSection] = useState<Section>(start ?? lastSection)
  const standalone = start === 'providers'
  if (!standalone) lastSection = section
  useEffect(() => {
    box.current?.showModal()
  }, [])
  return (
    <dialog ref={box} className={standalone ? 'settings harness-center' : 'settings'}
      aria-label={standalone ? '하네스 관리' : '설정'} onClose={onClose} {...backdrop}>
      {!standalone && <nav className="settings-nav" aria-label="설정 구획">
        <div className="drag" />
        <button className="quiet settings-back" onClick={() => box.current?.close()}>
          <span className="settings-back-label"><Glyph name="arrowLeft" size={13} />돌아가기</span>
          <kbd>esc</kbd>
        </button>
        {SECTIONS.map(([id, name]) => (
          <button
            key={id}
            className={SECTION_BREAK.has(id) ? 'row settings-item settings-item-break' : 'row settings-item'}
            aria-current={section === id ? 'true' : undefined}
            onClick={() => setSection(id)}
          >
            <Glyph name={SECTION_ICON[id]} size={14} />
            <span>{name}</span>
          </button>
        ))}
      </nav>}
      <div className={section === 'providers' ? 'settings-body harness-body' : 'settings-body'} key={section}>
        <div className={section === 'providers' ? 'settings-page harness-page' : 'settings-page'}>
          <header className="settings-title">
            {standalone && <Mark size={28}/>}
            <h1>{SECTIONS.find(([id]) => id === section)?.[1]}</h1>
            {standalone && <button type="button" className="quiet harness-close" aria-label="하네스 관리 닫기" onClick={() => box.current?.close()}>
              <kbd>esc</kbd><Glyph name="close" size={17}/>
            </button>}
          </header>
          {notice}
          {section === 'storage' && <StorageSettings />}
          {section === 'update' && <AppUpdateSettings state={update} run={run} />}
          {section === 'look' && <LookPicker look={look} onChange={onLook} />}
          {section === 'providers' && <Recover title="하네스 관리 화면을 열 수 없습니다">
            <HarnessPanel onAgents={onAgents} onSessionsChanged={onSessionsChanged} providers={providers}
              onProviders={onProviders} models={models} run={run}/>
          </Recover>}
          {section === 'desktop' && <ConnectionSettings data={desk} onData={onDeskData} />}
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
              <RoleSettings agents={agents} />
            </Recover>
          )}
          {section === 'library' && <Library items={library} onInstall={onInstallLibrary} onRemove={onRemoveLibrary} />}
          {section === 'archive' && <ArchiveList onChanged={onSessionsChanged} />}
          {section === 'compact' && <CompactSettingsForm />}
          {section === 'usage' && <UsageReportView clis={[...providers.providers, ...agents]} />}
          {section === 'diagnostics' && <Diagnostics onSection={setSection} />}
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


type HarnessProps = Pick<Props, 'onAgents' | 'onSessionsChanged' | 'providers' | 'onProviders' | 'models' | 'run'>

// 작업 공간과 설정에서 같은 관리 화면을 사용한다. 모델을 열기 전에는 CLI로 모델 조회를 보내지 않는다.
function HarnessPanel({ onAgents, onSessionsChanged, providers, onProviders, models, run }: HarnessProps) {
  const [page, setPage] = useState<'list' | 'models' | 'accounts'>('list')
  const [target, setTarget] = useState('')
  const [accountsOpened, setAccountsOpened] = useState(false)
  const nav = useRef<HTMLDivElement>(null)
  const scroll = useRef(0)
  const show = (next: typeof page, id?: string) => {
    const body = nav.current?.closest('.settings-body')
    if (body && page === 'list') scroll.current = body.scrollTop
    if (next === 'models') {
      const choice = models.clis.find(c => c.agent === id && (!c.provider || c.provider === LOGIN_PROVIDER))
        ?? models.clis.find(c => c.agent === id)
      setTarget(choice?.value ?? '')
    }
    if (next === 'accounts') setAccountsOpened(true)
    setPage(next)
    if (body) requestAnimationFrame(() => {
      body.scrollTop = next === 'list' ? scroll.current : 0
      // 행에서 이동하면 방금 누른 단추가 숨겨진다. 다음 Tab으로 새 설정에 진입하게 한다.
      if (id && (document.activeElement === document.body || document.activeElement?.closest('[hidden]'))) {
        nav.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll:true })
      }
      if (next === 'accounts' && id && id !== 'claude') body.querySelector('.coral-settings')?.scrollIntoView({ block:'nearest' })
    })
  }
  return <>
    <div ref={nav} className="cli-views" role="group" aria-label="하네스 관리 화면">
      <button type="button" aria-pressed={page === 'list'} onClick={() => show('list')}>내 하네스</button>
      <button type="button" aria-pressed={page === 'models'} onClick={() => show('models')}>모델 관리</button>
      <button type="button" aria-pressed={page === 'accounts'} onClick={() => show('accounts')}>계정 및 API 키</button>
    </div>
    <div hidden={page !== 'list'}>
      <CliManager onAgents={onAgents} onRemoved={onSessionsChanged} run={run} visible={page === 'list'}
        onModels={id => show('models', id)} onAccounts={id => show('accounts', id)}/>
    </div>
    {page === 'models' && <div className="harness-secondary"><ModelSettingsForm {...models} initialCli={target}/></div>}
    {accountsOpened && <div className="harness-secondary" hidden={page !== 'accounts'}>
      <h2>Claude Code</h2>
      <ProviderSettings state={providers} onChange={onProviders} />
      <CoralSettings />
    </div>}
  </>
}
