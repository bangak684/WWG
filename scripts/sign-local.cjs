// electron-builder signs all nested executables first. Only the main app uses
// Electron safeStorage. Keep the private key in the login keychain.
const { execFileSync } = require('node:child_process')
const { readFileSync, existsSync } = require('node:fs')
const { join } = require('node:path')
const { homedir } = require('node:os')

function signLocal({ electronPlatformName, appOutDir }) {
  if (electronPlatformName !== 'darwin') return
  const pin = join(homedir(), 'Library/Application Support/WWG/local-signing.sha1')
  if (!existsSync(pin)) {
    console.warn('WWG 로컬 서명 키를 설정하지 않아 임시 서명을 유지합니다.')
    return
  }
  const fingerprint = readFileSync(pin, 'utf8').trim().toUpperCase()
  if (!/^[0-9A-F]{40}$/.test(fingerprint)) throw Error('WWG 로컬 서명 인증서 지문을 확인하세요.')
  const app = join(appOutDir, 'WWG.app')
  const identifier = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim()
  if (identifier !== 'app.wwg.desktop') throw Error('WWG 앱 식별자가 다릅니다.')
  const codesign = (...args) => execFileSync('/usr/bin/codesign', [...args, app], { stdio: 'inherit' })
  // Do not preserve an ad-hoc signature's per-build cdhash requirement.
  codesign('--force', '--sign', fingerprint, '--timestamp=none', '--preserve-metadata=identifier,entitlements,flags')
  codesign('--verify', '--deep', '--strict')
  codesign('--verify', '-R', '=identifier "app.wwg.desktop" and certificate leaf = H"' + fingerprint + '"')
  console.log('WWG 로컬 인증서로 서명 및 확인 완료')
}
module.exports = signLocal
