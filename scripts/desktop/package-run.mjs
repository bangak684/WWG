// 빌드된 app.asar를 같은 버전의 Electron에서 실행한다. 실제 WWG와 별개인 임시 홈을 쓴다.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import electron from 'electron'

const harness = process.argv.includes('--harness')
const bundle = process.argv.slice(2).find(arg => !arg.startsWith('--'))
const asar = harness && !bundle ? resolve('.') : resolve(bundle ?? 'release/mac-arm64/WWG.app','Contents/Resources/app.asar')
const repeats = Number(process.argv.find(arg=>arg.startsWith('--repeat='))?.slice(9) ?? 0)
if (!Number.isInteger(repeats) || repeats < 0 || repeats > 120) throw Error('--repeat=0~120 범위에서 고르세요.')
if (!existsSync(asar)) throw Error('npm run package로 앱을 빌드한 뒤 WWG.app 경로를 전달하세요.')
if (harness && !bundle && !existsSync(join(asar,'out/main/index.js'))) throw Error('npm run build가 필요합니다.')
const root = mkdtempSync(join(realpathSync(tmpdir()),'wwg-package-'))
try {
  for (const part of ['home','profile','project','tmp','cache']) mkdirSync(join(root,part))
  const env = {
    HOME:join(root,'home'), TMPDIR:join(root,'tmp'), SHELL:'/usr/bin/false', PATH:'/bin:/usr/bin', WWG_QA_REPEATS:String(repeats),
    LANG:'ko_KR.UTF-8', WWG_QA_TMP:root, WWG_QA_NODE:process.execPath, WWG_QA_ASAR:asar,
    CLAUDE_CONFIG_DIR:join(root,'home/.claude'),DSH_HOME:join(root,'home/.dsh'),
  }
  const args = ['scripts/desktop/package-check.cjs']
  if (harness) args.push('--harness')
  if (process.argv.includes('--screenshots')) args.push('--screenshots')
  await new Promise((ok,fail) => {
    const task = spawn(electron,args,{ env,stdio:'inherit',timeout:60_000 + repeats * 12_000 })
    task.once('error',fail)
    task.once('exit',(code,signal) => code === 0 ? ok() : fail(new Error('패키지 화면 확인 실패 ' + (signal ?? code))))
  })
} finally {
  rmSync(root,{ recursive:true,force:true })
}
