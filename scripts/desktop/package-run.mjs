// 빌드된 app.asar를 같은 버전의 Electron에서 실행한다. 실제 WWG와 별개인 임시 홈을 쓴다.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electron from 'electron'

const harness = process.argv.includes('--harness')
const expiry = process.argv.includes('--real-expiry')
if (expiry && !harness) throw Error('--real-expiry는 --harness 검사에서만 사용합니다.')
const bundle = process.argv.slice(2).find(arg => !arg.startsWith('--'))
// --source는 현재 작업본을 따로 빌드해 기존 out/과 패키지를 건드리지 않는다.
const source = process.argv.includes('--source')
if (source && bundle) throw Error('--source와 앱 경로 중 하나만 고르세요.')
const packaged = harness && !bundle ? resolve('.') : resolve(bundle ?? 'release/mac-arm64/WWG.app','Contents/Resources/app.asar')
const repeats = Number(process.argv.find(arg=>arg.startsWith('--repeat='))?.slice(9) ?? 0)
if (!Number.isInteger(repeats) || repeats < 0 || repeats > 120) throw Error('--repeat=0~120 범위에서 고르세요.')
if (!source && !existsSync(packaged)) throw Error('npm run package로 앱을 빌드한 뒤 WWG.app 경로를 전달하세요.')
if (!source && harness && !bundle && !existsSync(join(packaged,'out/main/index.js'))) throw Error('npm run build가 필요합니다.')
const root = mkdtempSync(join(realpathSync(tmpdir()),'wwg-package-'))
let buildDir
try {
  if (source) {
    buildDir = mkdtempSync(resolve('scripts/desktop/.qa-build-'))
    execFileSync(resolve('node_modules/.bin/electron-vite'),['build','--outDir',join(buildDir,'out'),'--logLevel','warn'],{stdio:'inherit'})
  }
  for (const part of ['home','profile','project','tmp','cache']) mkdirSync(join(root,part))
  const env = {
    HOME:join(root,'home'), TMPDIR:join(root,'tmp'), SHELL:'/usr/bin/false', PATH:'/bin:/usr/bin', WWG_QA_REPEATS:String(repeats),
    LANG:'ko_KR.UTF-8', WWG_QA_TMP:root, WWG_QA_NODE:process.execPath, WWG_QA_ASAR:buildDir ?? packaged,
    CLAUDE_CONFIG_DIR:join(root,'home/.claude'),DSH_HOME:join(root,'home/.dsh'),
  }
  const args = ['scripts/desktop/package-check.cjs']
  if (harness) args.push('--harness')
  if (expiry) args.push('--real-expiry')
  if (process.argv.includes('--screenshots')) {
    args.push('--screenshots')
    if (source) {
      env.WWG_QA_SHOTS = mkdtempSync(resolve('scripts/desktop/.qa-captures-'))
      console.log('화면 저장 폴더',env.WWG_QA_SHOTS)
    }
  }
  await new Promise((ok,fail) => {
    const task = spawn(electron,args,{ env,stdio:'inherit',timeout:60_000 + repeats * 12_000 + (expiry ? 320_000 : 0) })
    task.once('error',fail)
    task.once('exit',(code,signal) => code === 0 ? ok() : fail(new Error('패키지 화면 확인 실패 ' + (signal ?? code))))
  })
} finally {
  if (buildDir) rmSync(buildDir,{ recursive:true,force:true })
  rmSync(root,{ recursive:true,force:true })
}
