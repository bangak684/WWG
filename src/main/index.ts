import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { deleteSession, forkSession, getSessionMessages, listSessions, query as sdkQuery, renameSession } from '@anthropic-ai/claude-agent-sdk'
import { app, autoUpdater, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, powerSaveBlocker, safeStorage, screen, shell } from 'electron'
import { WWG_VERSION } from '../shared/version'
import { appUpdates, latestPackage, restartWhenIdle, updateChannels } from './app-update'
import { gitUpdates, type GitBuild } from './git-update'
import { isSafeExternalUrl } from '../shared/links'
import { CLAUDE, type WwgEvent } from '../shared/types'
import { createRuleStore } from './allow-rules'
import { createClaudeReviewer, setApprovalLog } from './approval'
import { createAgentStore, createSessionIndex } from './agents'
import { createArchive } from './archive'
import { personalStorage } from './storage'
import { codexImages } from './codex-images'
import { Desk } from './desk'
import { DesktopLink } from './desktop-link'
import { registerDesk } from './desk-ipc'
import { affectsWakeGuard, createWakeGuard } from './awake'
import { rendererEvents } from './renderer-events'
import { areaOf, diagnostics } from './diagnostics'
import { redactDiagnostic } from './redact'
import { readDiff } from './diff'
import { readGit } from './git'
import { ImageUploads } from './image-uploads'
import { registerIpc } from './ipc'
import { registerLaterIpc } from './ipc-later'
import { createLibrary } from './library'
import { LIBRARY_TOOLS, libraryServer } from './library-mcp'
import { librarySkills } from '../shared/skills'
import { Notifier, type Notice } from './notify'
import { localClaudeQuery } from './paths'
import { sharedVault } from './vault'
import { createProviderStore } from './providers'
import { SessionManager } from './sessions'
import { subagentOptions } from './subagent'
import { loginShellEnv } from './shell-env'
import { Scheduler } from './schedules'
import { coralBridge } from './coral'
import { balances } from './balances'
import { dshUsage } from './dsh-usage'
import { createUsageStore } from './usage'
import { DEFAULT_COMPACT, isCompactSettings, upgradeCompact } from '../shared/compaction'
import { DEFAULT_MODELS, isModelSettings } from '../shared/models'
import { DEFAULT_MULTI, isMultiSettings } from '../shared/multi'
import { DEFAULT_SUBAGENTS, isSubagentSettings } from '../shared/subagents'
import { DEFAULT_LOOK, isLook, tokensOf, type Look } from '../shared/themes'
import { loadJson, saveJson } from './json-file'
import { cliSources, createLimits } from './limits'
import { isBounds, MIN_HEIGHT, MIN_WIDTH, usable, type Bounds } from './window-state'
import { createWorktree, createWorktreeStore, git } from './worktrees'
import { loadWorkspaces, saveWorkspaces } from './workspaces'

const indexHtml = join(import.meta.dirname, '../renderer/index.html')
declare const __WWG_GIT__: GitBuild
const appUrl = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(indexHtml).href

// macOS에서는 키체인의 WWG 전용 키로 암호화한다. 리눅스에서 OS 보관소 없이 평문 키로 떨어지면 쓰지 않는다
const vault = sharedVault({
  available: async () => (await safeStorage.isAsyncEncryptionAvailable()) && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
})

let win: BrowserWindow | null = null
const toRenderer = rendererEvents(event => {
  if (win && !win.isDestroyed()) win.webContents.send('wwg:event', event)
})
let quitting: 'no' | 'asking' | 'yes' = 'no'
let look: Look = DEFAULT_LOOK // 테마와 밝기. 준비되면 파일에서 읽는다
const windowBg = () => tokensOf(look.theme, nativeTheme.shouldUseDarkColors).bg

function createWindow(): void {
  // 지난번의 자리와 크기로 연다
  const boundsFile = join(app.getPath('userData'), 'window.json')
  const saved = usable(loadJson<Bounds | null>(boundsFile, (v): v is Bounds | null => isBounds(v), null), screen.getAllDisplays().map((d) => d.workArea))
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    ...saved,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: 'WWG',
    // 제목 줄 없이 신호등 단추만 왼쪽 목록 위에 둔다. 창은 목록 위쪽과 대화 머리를 잡고 옮긴다
    titleBarStyle: 'hiddenInset',
    backgroundColor: windowBg(), // 화면이 그려지기 전에도 테마의 바탕색이 보인다
    webPreferences: {
      additionalArguments: [`--wwg-look=${JSON.stringify(look)}`],
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url).catch(() => {
      void dialog.showMessageBox({ type: 'warning', message: '브라우저를 열지 못했습니다.', detail: '기본 브라우저 설정을 확인하고 다시 시도하세요.' })
    })
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(appUrl)) event.preventDefault()
  })
  // 창을 닫아도 세션은 계속 돈다. 화면 상태를 잃지 않게 닫지 않고 숨긴다
  win.on('close', (event) => {
    try {
      if (win) saveJson(boundsFile, win.getNormalBounds())
    } catch (err) {
      console.error('WWG: 창 자리 저장 실패', err)
    }
    if (quitting === 'yes') return
    event.preventDefault()
    win?.hide()
  })
  win.on('closed', () => {
    win = null
    toRenderer.flush()
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(indexHtml)
}

// 창에 붙인 시트로 묻는다. 창 없이 띄우면 macOS에서는 답할 때까지 메인 스레드가 멈춰 모든 세션이 선다
async function ask(message: string, yes: string): Promise<boolean> {
  const options = { type: 'warning' as const, message, buttons: [yes, '취소'], defaultId: 1, cancelId: 1 }
  win?.show()
  const { response } = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
  return response === 0
}

// 알림마다 하나씩, 세션별로 가장 최근 것만 남긴다. 참조를 놓치면 눌러도 click이 오지 않는다
const shown = new Map<string, Notification>()

function showNotice(notice: Notice): void {
  if (!Notification.isSupported()) return
  shown.get(notice.key)?.close()
  const n = new Notification({ title: notice.title, body: notice.body })
  n.on('click', () => {
    if (!win || win.isDestroyed()) return
    win.show()
    win.focus()
    toRenderer.send({ type: 'select', key: notice.key })
  })
  n.on('close', () => {
    if (shown.get(notice.key) === n) shown.delete(notice.key)
  })
  shown.set(notice.key, n)
  n.show()
}

function bringForward() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

// 같은 사용자 데이터 폴더의 세션과 예약은 한 프로세스만 관리한다.
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', bringForward)
  void app.whenReady().then(startApp)
}

async function startApp() {
  const file = join(app.getPath('userData'), 'workspaces.json')
  let workspaces = loadWorkspaces(file)
  // WWG가 대신 답한 권한 요청을 한 줄씩 남긴다. 대화의 도구 결과 앞에도 [자동 허용: …]으로 보인다
  setApprovalLog(join(app.getPath('userData'), 'auto-approvals.jsonl'))
  const agentSessions = createSessionIndex(join(app.getPath('userData'), 'agent-sessions.json'))
  const shellEnv = await loginShellEnv()
  const home = app.getPath('home')
  const claudeHome = isAbsolute(shellEnv.CLAUDE_CONFIG_DIR ?? '') ? shellEnv.CLAUDE_CONFIG_DIR : join(home, '.claude')
  const dshHome = isAbsolute(shellEnv.DSH_HOME ?? '') ? shellEnv.DSH_HOME : join(home, '.dsh')
  const providers = await createProviderStore({ claudeHome, file: join(app.getPath('userData'), 'providers.json'), secretsFile: join(app.getPath('userData'), 'provider-secrets.json'), vault })
  const worktrees = createWorktreeStore(join(app.getPath('userData'), 'worktrees.json'))
  const worktreeRoot = join(app.getPath('userData'), 'worktrees')
  const log = diagnostics(join(app.getPath('userData'), 'diagnostics.json'))
  const awake = createWakeGuard(powerSaveBlocker, (mode) => {
    if (win && !win.isDestroyed()) win.webContents.send('wwg:awake', mode)
  })
  let desk: Desk | undefined
  let desktop: DesktopLink | undefined
  const activeDelegates = new Set<symbol>()
  const updateAwake = () => {
    try { awake.update(quitting !== 'yes' && (activeDelegates.size > 0 || !!desk?.imageCount || manager.hasRunningWork() || (!!desktop?.snapshot().enabled && !!desk?.desktopRunning)), multi.sleepMode) }
    catch (error) { log.record('app', error) }
  }
  const send = (e: WwgEvent) => {
    try { desk?.observe(e) } catch (err) { log.record('app', err) }
    if (affectsWakeGuard(e)) updateAwake()
    if (e.type === 'ops') {
      for (const op of e.ops) if (op.op === 'add' && op.entry.kind === 'error') log.record('session', op.entry.text)
    }
    notifier.observe(e)
    toRenderer.send(e)
  }
  const library = createLibrary(join(app.getPath('userData'), 'library'))
  const usage = createUsageStore(join(app.getPath('userData'), 'usage.json'))
  const meter = dshUsage(join(dshHome, 'sessions'), usage, agentSessions.registered)
  const compactFile = join(app.getPath('userData'), 'compact.json')
  const originalCompact = loadJson(compactFile, isCompactSettings, DEFAULT_COMPACT)
  let compact = upgradeCompact(originalCompact)
  if (compact !== originalCompact) saveJson(compactFile, compact)
  const modelFile = join(app.getPath('userData'), 'models.json')
  let models = loadJson(modelFile, isModelSettings, DEFAULT_MODELS)
  const multiFile = join(app.getPath('userData'), 'multi.json')
  let multi = loadJson(multiFile, isMultiSettings, DEFAULT_MULTI)
  const subagentFile = join(app.getPath('userData'), 'subagents.json')
  let subagents = loadJson(subagentFile, isSubagentSettings, DEFAULT_SUBAGENTS)
  const lookFile = join(app.getPath('userData'), 'look.json')
  look = loadJson(lookFile, isLook, DEFAULT_LOOK)
  nativeTheme.themeSource = look.mode // 확인 창 같은 시스템 화면과 prefers-color-scheme이 이 밝기를 따른다
  // manager보다 먼저 만들고, describe는 알릴 때에야 부르므로 나중에 채워도 된다
  const notifier: Notifier = new Notifier({
    isFocused: () => win !== null && !win.isDestroyed() && win.isVisible() && win.isFocused(),
    show: showNotice,
    describe: (key) => manager.describe(key),
    level: () => multi.notify,
  })
  const accounts = balances(join(app.getPath('userData'),'usage-accounts.json'), join(dshHome, '.credentials.yaml'))
  const coral = coralBridge(app.getPath('userData'), vault, dshHome)
  await coral.restore()
  let checkingImage = 0
  let limits: ReturnType<typeof createLimits>
  const agents = createAgentStore(join(app.getPath('userData'), 'agents.json'), shellEnv.PATH ?? '', agentSessions, {
    env: shellEnv,
    launch: coral.launch,
    trash: file => shell.trashItem(file), reveal: file => shell.showItemInFolder(file),
    externalBusy: id => !!limits?.busy(id) || (id === 'codex' && (!!desk?.imageCount || checkingImage > 0)),
    deactivate: id => scheduler.pauseAgent(id),
  })
  const query = localClaudeQuery(sdkQuery, agents.claudePath)
  // 각 CLI가 자기 로그인으로 조회한 구독 한도. 설정의 사용량에서 본다
  limits = createLimits({
    sources: cliSources({ query, env: shellEnv, cwd: app.getPath('userData') }).concat(accounts.sources),
    locked: id => agents.maintenance.holds(id),
  })
  const storage = personalStorage(app.getPath('userData'), vault, ask)
  const { drafts, turns } = storage
  const expire = setInterval(() => void drafts.expire().catch(e => log.record('app', e)), 3_600_000)
  app.on('will-quit', () => clearInterval(expire))
  const manager = new SessionManager({
    reportFailure: message => log.record('session', message),
    confirmAccess: ask,
    backupFollowup: (row,retry) => drafts.write(row,retry),
    fileCheckpoints: () => multi.fileCheckpoints !== false,
    turns,
    cancelTeam: id => desk?.cooperation.cancel(id),
    teamMembers: (dir, agent) => desk?.teamMembers(dir, agent) ?? new Set(),
    canDelegate: (view, parallel) => desk?.canDelegate(view, parallel) ?? false,
    delegate: (input, decision) => desk?.collaborate({ type: 'team', ...input }, decision),
    turnEnded: (key, error) => { try { desk?.result(key, error) } catch (err) { log.record('app', err) } },
    sdk: { query, listSessions, getSessionMessages, forkSession, renameSession, deleteSession },
    archive: createArchive(join(app.getPath('userData'), 'archive.json')),
    // 설치한 스킬·플러그인은 요약만 프롬프트에 넣는다. Claude는 WWG 도구로, 다른 에이전트는 파일을 읽어 본문을 불러온다
    library: (agent) => {
      if (!library.list().length) return {}
      if (agent !== CLAUDE) return { append: library.catalog('file') }
      return { append: library.catalog('tool'), mcpServers: { wwg: libraryServer(library) }, allowedTools: LIBRARY_TOOLS }
    },
    // 입력창의 '$' 멘션에 고를 수 있는 스킬 목록
    skills: () => librarySkills(library.list()),
    // 꺼 둔 CLI도 지난 세션을 찾고 이어 할 때는 필요하다.
    get agents() { return agents.sdks },
    maintaining: (id) => agents.maintenance.holds(id),
    env: shellEnv,
    emit: send,
    readGit,
    providers,
    usage,
    dshMeter: meter.session,
    dshPicture: meter.picture,
    compact: () => compact,
    worktrees: {
      list: (workspace) => worktrees.list(workspace),
      create: async (workspace) => {
        const rec = await createWorktree(workspace, { root: worktreeRoot, git, now: Date.now() })
        worktrees.add(rec)
        return rec
      },
    },
    rules: createRuleStore(join(app.getPath('userData'), 'allow-rules.json')),
    subagents: ({ dir, ask, env, sessionId, sessionDone, onMeter, parentSignal }) => {
      const review = createClaudeReviewer(query, { env })
      return subagentOptions(agents.enabled, subagents, {
        index: agentSessions, beginDelegate: agents.beginDelegate, cwd: dir, env: shellEnv, review, ask, sessionId, sessionDone, onMeter, parentSignal, launch: coral.launch,
        activity: (id, working) => {
          if (working) activeDelegates.add(id)
          else activeDelegates.delete(id)
          updateAwake()
        },
      })
    },
  })

  const deskChanged = () => {
    updateAwake()
    if (win && !win.isDestroyed()) win.webContents.send('wwg:deskChanged', desk?.active ?? 0)
  }
  const images = codexImages(shellEnv, agentSessions.dataDir)
  desk = new Desk({ generateImage: async (...args) => {
    if (agents.maintenance.holds('codex')) throw new Error('Codex 관리 작업을 마친 뒤 다시 시도하세요.')
    return images.generate(...args)
  }, root: join(app.getPath('userData'), 'parallel'), manager, folders: () => workspaces,
    agents: () => agents.choices.map((a) => a.id), agentNames: () => Object.fromEntries(agents.choices.map((a) => [a.id, a.name])), emit: send, notify: deskChanged })
  desktop = new DesktopLink({ dir: join(app.getPath('userData'), 'desktop-mcp'), env: shellEnv, desk,
    notify: deskChanged, approve: (text) => ask(text, '허용') })
  void desktop.restore()
  const timer = setInterval(() => { try { desk?.sweep() } catch (err) { log.record('app', err) } }, 30000)

  const scheduler = new Scheduler({
    file: join(app.getPath('userData'), 'schedules.json'),
    get agents() { return agents.all.map((a) => a.id) },
    workspaces: () => workspaces,
    // 예약 실행도 권한은 평소처럼 묻는다. 묻는 동안 세션은 "승인" 뱃지를 달고 기다린다
    fire: async (s) => {
      if (!agents.choices.some((a) => a.id === s.agent)) throw new Error('사용 CLI가 꺼져 있거나 삭제되었습니다.')
      const view = await manager.open(s.workspace, null, s.agent, { worktree: s.worktree })
      if (quitting === 'yes') throw new Error('종료 중에는 예약을 실행할 수 없습니다.')
      send({ type: 'opened', view })
      await manager.send(view.key, s.prompt, [], true) // 일이 끝나면 프로세스를 닫는다
      return view.key
    },
    isActive: (key) => manager.isActive(key),
    emit: (schedules) => send({ type: 'schedules', schedules }),
    reportFailure: message => log.record('session', message),
  })
  scheduler.load()
  scheduler.start()
  // 보관한 지 14일이 지난 세션의 기록을 지운다. 켤 때 한 번, 그 뒤로 한 시간마다
  void manager.sweep()
  setInterval(() => void manager.sweep(), 3_600_000)

  const handle = (channel: string, fn: (...args: unknown[]) => unknown) =>
    ipcMain.handle(channel, async (event, ...args) => {
      // 우리 화면의 최상위 프레임에서 온 요청만 받는다
      if (event.senderFrame !== win?.webContents.mainFrame || !event.senderFrame.url.startsWith(appUrl)) throw new Error('잘못된 요청')
      try {
        const result = await fn(...args)
        // 열린 세션의 응답에는 지금까지의 streamingText가 이미 포함된다.
        if (channel === 'wwg:open' || channel === 'wwg:openSubagent' || channel === 'wwg:fork') toRenderer.flush()
        return result
      } catch (err) {
        if (err instanceof Error && err.message !== '잘못된 요청') log.record(areaOf(channel), err)
        // Electron은 거절한 IPC의 오류 문구를 콘솔과 화면 양쪽에 전달한다.
        const detail = err instanceof Error ? err.message : typeof err === 'string' ? err : '요청을 처리하지 못했습니다.'
        throw new Error(redactDiagnostic(detail))
      }
    })
  const canUpdate = app.isPackaged && process.platform === 'darwin' && process.arch === 'arm64'
  const restartIssue = () => {
    if (quitting !== 'no') return '종료 요청을 처리하고 있습니다.'
    if (storage.busy) return '데이터 보관 설정을 적용하고 있습니다.'
    if (drafts.unsavedCount) return '저장하지 못한 초안이 있습니다. 작업함에서 저장을 다시 시도하세요.'
    if (manager.pendingMessages().total) return '작업함의 전송 대기 메시지를 먼저 처리하세요.'
    if (manager.activeCount() || manager.hasRunningWork() || activeDelegates.size || desk?.imageCount || desk?.desktopRunning || agents.maintenance.running)
      return '진행 중인 작업이 있습니다. 작업이 끝나면 다시 시작하세요.'
  }
  const updates = appUpdates({
    native: canUpdate ? autoUpdater : null,
    channels: updateChannels(join(app.getPath('userData'), 'update-channel.json')),
    latest: channel => latestPackage(WWG_VERSION, fetch, undefined, channel, __WWG_GIT__.source),
    git: gitUpdates(__WWG_GIT__, shellEnv.PATH ?? '', commit => ask(
      'bangak684/WWG의 stable 커밋 ' + commit + '을 이 Mac에서 빌드하고 서명합니다.\n\n저장소의 코드와 의존성 설치 스크립트가 내 계정 권한으로 실행됩니다. 신뢰하는 커밋인지 확인하세요.',
      '빌드하고 업데이트')),
    send: state => {
      if (win && !win.isDestroyed()) win.webContents.send('wwg:appUpdateChanged', state)
    },
    restart: () => restartWhenIdle({
      blocked: restartIssue,
      confirm: () => ask('WWG를 다시 시작해 업데이트를 적용합니다. 보내지 않은 첨부 파일은 다시 선택해야 합니다.', '지금 다시 시작'),
      drain: () => drafts.drain(),
      install: () => autoUpdater.quitAndInstall(),
    }),
  })
  // Squirrel이 before-quit보다 먼저 창을 닫는다. 평소의 창 숨기기를 건너뛴다.
  if (canUpdate) autoUpdater.on('before-quit-for-update', () => { quitting = 'yes' })
  handle('wwg:appUpdate', updates.snapshot)
  handle('wwg:checkAppUpdate', updates.check)
  handle('wwg:setUpdateChannel', updates.setChannel)
  handle('wwg:downloadAppUpdate', updates.download)
  handle('wwg:restartForUpdate', updates.apply)
  const updateTimer = canUpdate ? setInterval(() => {
    if (updates.snapshot().channel !== 'git') void updates.check()
  }, 4 * 60 * 60_000) : undefined
  const gitTimer = canUpdate ? setInterval(() => {
    if (updates.snapshot().channel === 'git') void updates.check()
  }, 5 * 60_000) : undefined
  app.on('will-quit', () => { clearInterval(updateTimer); clearInterval(gitTimer); updates.close() })
  handle('wwg:storageState', storage.state)
  handle('wwg:changeStorage', storage.change)
  handle('wwg:migrateProviderKey', async id => {
    if (typeof id !== 'string' || !providers.has(id)) throw Error('잘못된 요청')
    if (!await ask('키체인으로 이전 키를 열어 Claude Code의 개인 프로필에 평문으로 옮깁니다. 저장을 확인한 뒤 WWG의 이전 키를 지웁니다.', '키 옮기기')) return providers.state()
    return providers.migrateKey(id)
  })
  handle('wwg:quotaEnabled', (id, enabled) => {
    accounts.set(id, enabled)
    limits.invalidate()
  })
  handle('wwg:coralState', () => coral.state())
  let connecting = false
  handle('wwg:coralConnect', async input => {
    if (connecting) throw Error('연결을 처리 중입니다.')
    connecting = true
    try {
      if (coral.state().legacy) {
        const move = input && typeof input === 'object' && 'source' in input && input.source === 'legacy'
        if (!await ask(move ? '이전 키를 키체인으로 열고 구독을 확인한 뒤 DeepSeek Harness에 평문으로 옮깁니다. 저장 후 WWG의 이전 키를 지웁니다.' : 'WWG에 암호화해 보관했던 이전 구독 키가 삭제됩니다.', move ? '키 옮기기' : '계속')) return coral.state()
      }
      const result = await coral.connect(input, () => ask('DeepSeek Harness에 저장된 CoralBricks 구독 키를 새 키로 교체합니다. 다른 계정 키는 그대로 둡니다.', '키 교체'))
      for (const id of ['opencode','deepseek']) agents.maintenance.invalidate(id, manager)
      limits.invalidate()
      return result
    } finally { connecting = false }
  })
  handle('wwg:savedDrafts', async () => {
    const saved = await drafts.read()
    const pending = manager.pendingMessages().ids
    return { ...saved, items:saved.items.filter(row => !pending.has(row.id)) }
  })
  handle('wwg:writeDraft', (v, retry) => drafts.write(v, retry === true))
  const uploads = new ImageUploads()
  registerDesk(handle, desk, desktop, () => win, uploads)
  handle('wwg:imageConnection', async () => {
    if (agents.maintenance.holds('codex')) return { ready:false, message:'Codex 관리 작업을 마친 뒤 다시 확인하세요.' }
    checkingImage++
    try { return await images.check() } finally { checkingImage-- }
  })
  handle('wwg:awakeMode', awake.mode)
  handle('wwg:diagnostics', log.list)
  handle('wwg:clearDiagnostics', log.clear)
  registerIpc({
    handle, uploads, imageIssue: issue => log.record('image', issue),
    manager,
    providers,
    get agents() { return agents.choices },
    getWorkspaces: () => workspaces,
    setWorkspaces: (dirs) => {
      workspaces = dirs
      saveWorkspaces(file, dirs)
    },
    pickFolder: async () => {
      const options = { properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> }
      const result = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    confirm: (message) => ask(message, '계속'),
    library,
    pickLibraryFolder: async () => {
      const options = { title: '설치할 스킬이나 플러그인 폴더', properties: ['openDirectory'] as Array<'openDirectory'> }
      const result = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    reveal: path => shell.showItemInFolder(path),
    readDiff,
    usage: () => meter.report(Date.now()),
  })
  registerLaterIpc({ handle, manager, worktrees, scheduler, agents, getWorkspaces: () => workspaces, openPath: (dir) => shell.openPath(dir), setBadge: (count) => { app.setBadgeCount(count) }, limits: (force) => limits.read(force), git, confirm: (message) => ask(message, '지우기'), ask, compact: { get: () => compact, set: (next) => { saveJson(compactFile, next); compact = next } }, multi: { get: () => multi, set: (next) => { saveJson(multiFile, next); multi = next; updateAwake() } },
    hasProvider: providers.has,
    models: { get: () => models, set: (next) => { saveJson(modelFile, next); models = next } },
    subagents: { get: () => subagents, set: (next) => { saveJson(subagentFile, next); subagents = next } },
    setLook: (next) => {
      saveJson(lookFile, next)
      look = next
      nativeTheme.themeSource = next.mode
      win?.setBackgroundColor(windowBg())
    },
  })

  app.on('will-quit', () => { coral.close(); clearInterval(timer); desk?.stopImages(); desktop?.close(); awake.update(false) })
  let draining = false
  app.on('before-quit', (event) => {
    if (storage.busy) { event.preventDefault(); return }
    if (drafts.busy || draining) {
      event.preventDefault()
      if (draining) return
      draining = true
      void drafts.drain().then(() => { draining = false; app.quit() })
      return
    }
    const active = manager.activeCount() + (desk?.imageCount ?? 0)
    const unsaved = drafts.unsavedCount
    const pending = manager.pendingMessages()
    const updating = agents.maintenance.running
    const building = updates.building()
    if (quitting === 'yes' || (active === 0 && unsaved === 0 && !updating && !building && !pending.total)) {
      quitting = 'yes'
      scheduler.stop()
      notifier.stop()
      agents.maintenance.cancelChecks()
      void manager.closeAll() // 대기 중인 요청을 풀고 SDK 프로세스를 닫는다
      return
    }
    event.preventDefault()
    if (quitting === 'asking') return
    quitting = 'asking'
    const message = [
      active ? '진행 중이거나 대기 중인 세션 ' + active + '개가 종료됩니다.' : '',
      pending.total ? '전송 대기 ' + pending.total + '개 중 글 ' + pending.saved + '개는 작업함에서 복구할 수 있습니다. 자동 전송되지는 않습니다.' : '',
      pending.images ? '대기 중인 첨부 이미지 ' + pending.images + '장은 종료하면 사라집니다.' : '',
      updating ? 'CLI 관리 작업이 아직 끝나지 않았습니다. 지금 종료하면 진행 중인 작업이 중단될 수 있습니다.' : '',
      building ? '진행 중인 Git 업데이트 빌드가 중단됩니다.' : '',
      unsaved ? `초안 ${unsaved}개의 변경 사항을 저장하지 못했습니다. 종료하면 변경 사항이 사라집니다. 취소 후 작업함에서 저장을 다시 시도할 수 있습니다.` : '',
    ].filter(Boolean).join('\n\n')
    void ask(message, unsaved ? '저장하지 않고 종료' : '종료').then(async (yes) => {
      quitting = yes ? 'yes' : 'no'
      if (!yes) return
      scheduler.stop()
      notifier.stop()
      agents.maintenance.cancelChecks()
      await manager.closeAll()
      app.quit()
    })
  })

  createWindow()
  if (canUpdate) void updates.check()
  app.on('activate', () => {
    if (win) bringForward()
    else createWindow()
  })
}

// 창을 닫아도 앱과 세션은 계속 돈다
app.on('window-all-closed', () => {})
