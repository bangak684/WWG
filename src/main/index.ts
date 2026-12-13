import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getSessionMessages, listSessions, query } from '@anthropic-ai/claude-agent-sdk'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { isSafeExternalUrl } from '../shared/links'
import { readGit } from './git'
import { registerIpc } from './ipc'
import { SessionManager } from './sessions'
import { loginShellEnv } from './shell-env'
import { loadWorkspaces, saveWorkspaces } from './workspaces'

const indexHtml = join(import.meta.dirname, '../renderer/index.html')
const appUrl = process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(indexHtml).href

let win: BrowserWindow | null = null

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
  win.on('closed', () => {
    win = null
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(indexHtml)
}

app.whenReady().then(async () => {
  const file = join(app.getPath('userData'), 'workspaces.json')
  let workspaces = loadWorkspaces(file)
  const manager = new SessionManager({
    sdk: { query, listSessions, getSessionMessages },
    env: await loginShellEnv(),
    emit: (e) => {
      if (win && !win.isDestroyed()) win.webContents.send('wwg:event', e)
    },
    readGit,
  })

  registerIpc({
    handle: (channel, fn) =>
      ipcMain.handle(channel, (event, ...args) => {
        // 우리 화면의 최상위 프레임에서 온 요청만 받는다
        if (event.senderFrame !== win?.webContents.mainFrame || !event.senderFrame.url.startsWith(appUrl)) throw new Error('잘못된 요청')
        return fn(...args)
      }),
    manager,
    getWorkspaces: () => workspaces,
    setWorkspaces: (dirs) => {
      workspaces = dirs
      saveWorkspaces(file, dirs)
    },
    pickFolder: async () => {
      const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    confirm: async (message) => (await dialog.showMessageBox({ type: 'warning', message, buttons: ['계속', '취소'], defaultId: 1, cancelId: 1 })).response === 0,
  })

  let quitting: 'no' | 'asking' | 'yes' = 'no'
  app.on('before-quit', (event) => {
    const active = manager.activeCount()
    if (quitting === 'yes' || active === 0) {
      void manager.closeAll() // 대기 중인 요청을 풀고 SDK 프로세스를 닫는다
      return
    }
    event.preventDefault()
    if (quitting === 'asking') return
    quitting = 'asking'
    void dialog.showMessageBox({ type: 'warning', message: `실행 중인 세션이 ${active}개 있습니다. 종료하면 중단됩니다.`, buttons: ['종료', '취소'], defaultId: 1, cancelId: 1 }).then(async ({ response }) => {
      quitting = response === 0 ? 'yes' : 'no'
      if (quitting !== 'yes') return
      await manager.closeAll()
      app.quit()
    })
  })

  createWindow()
  app.on('activate', () => {
    if (!win) createWindow()
  })
})

// 창을 닫아도 앱과 세션은 계속 돈다
app.on('window-all-closed', () => {})
