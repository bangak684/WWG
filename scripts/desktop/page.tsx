import { useState } from 'react'
import { Chat } from '../../src/renderer/src/Chat'
import { TeamActivities } from '../../src/renderer/src/LeadBoard'
import { ChatTasks } from '../../src/renderer/src/TaskDesk'
import { SubagentPanel } from '../../src/renderer/src/SubagentPanel'
import { DEFAULT_MODELS } from '../../src/shared/models'
import type { DeskSnapshot, Job } from '../../src/shared/desk'
import { createRoot } from 'react-dom/client'
import type { SessionView } from '../../src/shared/types'
import { ConnectionStatus } from '../../src/renderer/src/SessionHealth'
import { TurnMeter } from '../../src/renderer/src/TurnMeter'
import { applyLook } from '../../src/renderer/src/applyLook'
import '../../src/renderer/src/styles.css'
import '../../src/renderer/src/workspace.css'
import '../../src/renderer/src/pictures.css'
import '../../src/renderer/src/desk.css'

const root = createRoot(document.getElementById('root')!)
type Sample = { key: string; views: Record<string, SessionView>; desk: DeskSnapshot }
function Scenario({ sample }: { sample: Sample }) {
  const view = sample.views[sample.key]
  const [page, setPage] = useState<'compose' | 'jobs' | 'team' | null>(null)
  const [child, setChild] = useState('')
  const open = (job: Job) => {
    if (job.key && sample.views[job.key]) return setChild(job.key)
    if (job.sessionId) void window.wwg.openTeamMember(job.id).then(member => setChild(member.key))
  }
  const noop = () => {}
  const agents = [{ id: 'fake', name: '로컬 CLI' }]
  const team = <ChatTasks data={sample.desk} mainOnly={false} page={page} setPage={setPage} onData={noop} connect={noop}
    sessionKey={view.key} dir={view.dir} agents={agents} folders={[view.dir]} first="fake"
    worktree={false} views={sample.views} go={open} openImage={noop} />
  return <div className="app" style={{ gridTemplateColumns: child ? 'minmax(0, 1fr) 325px' : 'minmax(0, 1fr)' }}>
    <TeamActivities agents={agents} leader={view} jobs={sample.desk.jobs} earlier={sample.desk.earlier} views={sample.views} inspecting={child} open={open}>
      <Chat cli="로컬 CLI" model="테스트" view={view} title={view.title} opening={{}} list={false} rail={false} findAt={0}
        tasks={team} notice={null} onToggleList={noop} onToggleRail={noop} onCloseFind={noop} onDiagnostics={noop}
        onRewind={noop} onFork={noop} picker={{ clis: [], models: [], settings: DEFAULT_MODELS, onPick: async () => {} }} />
    </TeamActivities>
    {child && sample.views[child] && <SubagentPanel view={sample.views[child]} cli="로컬 CLI" onClose={() => setChild('')} onOpenMain={noop} />}
  </div>
}
const testApi = window.wwg as typeof window.wwg & { onTestTeam(fn: (sample: Sample) => void): void }
testApi.onTestTeam(sample => {
  applyLook({ theme: 'wwg', mode: 'light' })
  root.render(<Scenario sample={sample} />)
})
let copy = ''
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s: string) => { copy = s } } })
Object.assign(window, {
  copied: () => copy,
  renderTest(view: SessionView, dark: boolean) {
    applyLook({ theme: 'wwg', mode: dark ? 'dark' : 'light' })
    root.render(<main className="chat">
      <header className="chat-head">
        <div className="chat-title"><h1>세션 진단 테스트</h1><p>Codex</p></div>
        <ConnectionStatus view={view} cli="Codex" onDiagnostics={() => {}} />
      </header>
      {view.turnId && <TurnMeter key={view.turnId} id={view.turnId} view={view} />}
    </main>)
  },
})
