// 실제 프로필, 키체인, 네트워크 없이 숨긴 Electron 창과 로컬 테스트 CLI의 연결을 확인한다.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'electron'

mkdirSync('release', { recursive: true })
const root = mkdtempSync(resolve('release/qa-desktop-'))
try {
  await build({ configFile: false, logLevel: 'warn', build: {
    ssr: 'scripts/desktop/main-entry.ts', outDir: join(root, 'main'), minify: false,
  } })
  await build({ root: 'scripts/desktop', base: './', configFile: false, logLevel: 'warn', plugins: [react()], build: {
    outDir: join(root, 'web'), emptyOutDir: false,
  } })
  const env = { ...process.env, HOME: root, WWG_QA_HOME: root, WWG_QA_NODE: process.execPath }
  delete env.ELECTRON_RUN_AS_NODE
  const args = ['scripts/desktop/check.cjs']
  if (process.argv.includes('--screenshots')) args.push('--screenshots')
  await new Promise((ok, fail) => {
    const process = spawn(electron, args, { env, stdio: 'inherit', timeout: 90_000 })
    process.on('error', fail)
    process.on('exit', (code, signal) => code === 0 ? ok() : fail(new Error('데스크톱 확인 실패 ' + (signal ?? code))))
  })
} finally { rmSync(root, { recursive: true, force: true }) }
