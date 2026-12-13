import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getSessionMessages, listSessions, query } from '@anthropic-ai/claude-agent-sdk'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { isSafeExternalUrl } from '../shared/links'
import { CLAUDE } from '../shared/types'
import { acpSdk } from './acp'
import { createClaudeReviewer, setApprovalLog } from './approval'
import { createSessionIndex, loadAgents } from './agents'
import { readGit } from './git'
import { registerIpc } from './ipc'
import { packagedClaudePath } from './paths'
import { SessionManager } from './sessions'
import { subagentServer } from './subagent'
import { loginShellEnv } from './shell-env'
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
  // WWG가 대신 답한 권한 요청을 한 줄씩 남긴다. 대화의 도구 결과 앞에도 [자동 허용: …]으로 보인다
  setApprovalLog(join(app.getPath('userData'), 'auto-approvals.jsonl'))
  const agentDefs = loadAgents(join(app.getPath('userData'), 'agents.json'))
  const agentSessions = createSessionIndex(join(app.getPath('userData'), 'agent-sessions.json'))
  const manager = new SessionManager({
    sdk: { query, listSessions, getSessionMessages },
    agents: Object.fromEntries(agentDefs.map((def) => [def.id, acpSdk(def, agentSessions)])),
    env: await loginShellEnv(),
    emit: (e) => {
      if (win && !win.isDestroyed()) win.webContents.send('wwg:event', e)
    },
    readGit,
    // subagent가 켜진 에이전트를 Claude 세션의 하위 에이전트 도구(mcp__<id>__delegate)로 붙인다. 권한 요청은 AI가 검토한다
    subagents: ({ dir, ask, env }) => {
      const review = createClaudeReviewer(query, { env, ...(app.isPackaged ? { claudePath: packagedClaudePath(process.resourcesPath) } : {}) })
      return Object.fromEntries(agentDefs.filter((def) => def.subagent).map((def) => [def.id, subagentServer({ def, index: agentSessions, cwd: dir, env, review, ask })]))
    },
    ...(app.isPackaged ? { claudePath: packagedClaudePath(process.resourcesPath) } : {}),
  })

  registerIpc({
    handle: (channel, fn) =>
      ipcMain.handle(channel, (event, ...args) => {
        // 우리 화면의 최상위 프레임에서 온 요청만 받는다
        if (event.senderFrame !== win?.webContents.mainFrame || !event.senderFrame.url.startsWith(appUrl)) throw new Error('잘못된 요청')
        return fn(...args)
      }),
    manager,
    // 자동 허용이 켜진 에이전트는 이름 옆에 보인다
    agents: [{ id: CLAUDE, name: 'Claude' }, ...agentDefs.map(({ id, name, approval }) => ({ id, name: approval === 'auto' ? `${name} · 자동 허용` : name }))],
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

  app.on('before-quit', (event) => {
    const active = manager.activeCount()
    if (quitting === 'yes' || active === 0) {
      quitting = 'yes'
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
