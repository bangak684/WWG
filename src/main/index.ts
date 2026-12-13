import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getSessionMessages, listSessions, query } from '@anthropic-ai/claude-agent-sdk'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { isSafeExternalUrl } from '../shared/links'
import { CLAUDE, type WwgEvent } from '../shared/types'
import { acpSdk } from './acp'
import { createSessionIndex, loadAgents } from './agents'
import { readGit } from './git'
import { registerIpc } from './ipc'
import { registerLaterIpc } from './ipc-later'
import { packagedClaudePath } from './paths'
import { SessionManager } from './sessions'
import { loginShellEnv } from './shell-env'
import { Scheduler } from './schedules'
import { createWorktree, createWorktreeStore, git } from './worktrees'
import { loadWorkspaces, saveWorkspaces } from './workspaces'

const indexHtml = join(import.meta.dirname, '../renderer/index.html')
const appUrl = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(indexHtml).href

let win: BrowserWindow | null = null
let quitting: 'no' | 'asking' | 'yes' = 'no'

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    title: 'WWG',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(appUrl)) event.preventDefault()
  })
  // 창을 닫아도 세션은 계속 돈다. 화면 상태를 잃지 않게 닫지 않고 숨긴다
  win.on('close', (event) => {
    if (quitting === 'yes') return
    event.preventDefault()
    win?.hide()
  })
  win.on('closed', () => {
    win = null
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

app.whenReady().then(async () => {
  const file = join(app.getPath('userData'), 'workspaces.json')
  let workspaces = loadWorkspaces(file)
  const agentDefs = loadAgents(join(app.getPath('userData'), 'agents.json'))
  const agentSessions = createSessionIndex(join(app.getPath('userData'), 'agent-sessions.json'))
  const worktrees = createWorktreeStore(join(app.getPath('userData'), 'worktrees.json'))
  const worktreeRoot = join(app.getPath('userData'), 'worktrees')
  const send = (e: WwgEvent) => {
    if (win && !win.isDestroyed()) win.webContents.send('wwg:event', e)
  }
  const manager = new SessionManager({
    sdk: { query, listSessions, getSessionMessages },
    agents: Object.fromEntries(agentDefs.map((def) => [def.id, acpSdk(def, agentSessions)])),
    env: await loginShellEnv(),
    emit: send,
    readGit,
    worktrees: {
      list: (workspace) => worktrees.list(workspace),
      create: async (workspace) => {
        const rec = await createWorktree(workspace, { root: worktreeRoot, git, now: Date.now() })
        worktrees.add(rec)
        return rec
      },
    },
    ...(app.isPackaged ? { claudePath: packagedClaudePath(process.resourcesPath) } : {}),
  })

  const agentIds = [CLAUDE, ...agentDefs.map((def) => def.id)]
  const scheduler = new Scheduler({
    file: join(app.getPath('userData'), 'schedules.json'),
    agents: agentIds,
    workspaces: () => workspaces,
    // 예약 실행도 권한은 평소처럼 묻는다. 묻는 동안 세션은 "승인" 뱃지를 달고 기다린다
    fire: async (s) => {
      const view = await manager.open(s.workspace, null, s.agent, { worktree: s.worktree })
      send({ type: 'opened', view })
      await manager.send(view.key, s.prompt)
      return view.key
    },
    isActive: (key) => manager.isActive(key),
    emit: (schedules) => send({ type: 'schedules', schedules }),
  })
  scheduler.load()
  scheduler.start()

  const handle = (channel: string, fn: (...args: unknown[]) => unknown) =>
    ipcMain.handle(channel, (event, ...args) => {
      // 우리 화면의 최상위 프레임에서 온 요청만 받는다
      if (event.senderFrame !== win?.webContents.mainFrame || !event.senderFrame.url.startsWith(appUrl)) throw new Error('잘못된 요청')
      return fn(...args)
    })
  registerIpc({
    handle,
    manager,
    agents: [{ id: CLAUDE, name: 'Claude' }, ...agentDefs.map(({ id, name }) => ({ id, name }))],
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
  })
  registerLaterIpc({ handle, manager, worktrees, scheduler, agents: agentIds, getWorkspaces: () => workspaces, git, confirm: (message) => ask(message, '지우기') })

  app.on('before-quit', (event) => {
    const active = manager.activeCount()
    if (quitting === 'yes' || active === 0) {
      quitting = 'yes'
      scheduler.stop()
      void manager.closeAll() // 대기 중인 요청을 풀고 SDK 프로세스를 닫는다
      return
    }
    event.preventDefault()
    if (quitting === 'asking') return
    quitting = 'asking'
    void ask(`실행 중인 세션이 ${active}개 있습니다. 종료하면 중단됩니다.`, '종료').then(async (yes) => {
      quitting = yes ? 'yes' : 'no'
      if (!yes) return
      await manager.closeAll()
      app.quit()
    })
  })

  createWindow()
  app.on('activate', () => {
    if (win) win.show()
    else createWindow()
  })
})

// 창을 닫아도 앱과 세션은 계속 돈다
app.on('window-all-closed', () => {})
