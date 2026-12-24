import { compareVersions } from '../../src/shared/update-version.ts'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import signing from '../sign-local.cjs'
import { buildZip } from './bundles.mjs'
import { current, deltaName, parsedVersion, temporary } from './files.mjs'
import { remote } from './github.mjs'
import { prepare } from './prepare.mjs'

const usage = `출시 전 정규 0.N.0 · 테스트 0.0.N · 정식 출시 1.0.0
npm run release:zip
npm run release:delta -- --from X.Y.Z [--to X.Y.Z] [--sparkle Sparkle-2.9.5.tar.xz]
npm run release:verify -- [--to X.Y.Z] [--from X.Y.Z] [--sparkle Sparkle-2.9.5.tar.xz]
npm run release:publish -- --from X.Y.Z --confirm v새버전 [--full-only | --sparkle 파일]
npm run release:cleanup -- --from X.Y.Z --confirm v이전버전 [--full-only | --sparkle 파일]`

export function options([action, ...args], appVersion = current) {
  const local = action === 'delta' || action === 'verify'
  const github = action === 'publish' || action === 'cleanup'
  if (!local && !github && action !== 'zip') throw Error(usage)
  const string = { type: 'string' }
  const { values } = parseArgs({ args, options: {
    ...(local && { to: string }),
    ...(action !== 'zip' && { from: string, sparkle: string }),
    ...(github && { confirm: string, 'full-only': { type: 'boolean' } }),
  } })
  const { from, confirm, sparkle, 'full-only': fullOnly } = values
  const target = parsedVersion(values.to ?? appVersion)
  const to = target.value
  if ((action === 'zip' || action === 'publish') && target.legacy) throw Error('0.0.1~0.0.6은 기존 배포본 전용입니다.')
  if (github && fullOnly) {
    const source = parsedVersion(from)
    if (source.major === 0 && target.major > 0 && to !== '1.0.0') throw Error('첫 정식 출시 버전은 1.0.0입니다.')
    if (target.test === source.test && compareVersions(target, source) <= 0) throw Error('같은 채널의 이전 버전보다 높아야 합니다.')
  } else if (github || action === 'delta' || from !== undefined) deltaName(from, to)
  if (sparkle !== undefined && (!from || fullOnly || !sparkle)) throw Error('패치에 사용할 Sparkle 공식 압축 파일을 지정하세요.')
  if (github) {
    if (action === 'cleanup' && target.test !== parsedVersion(from).test) {
      throw Error('다른 채널의 릴리스를 삭제할 수 없습니다.')
    }
    if (action === 'publish' && !target.test && parsedVersion(from).test) {
      throw Error('정규판 게시 시 --from에는 직전 정규판을 지정하세요.')
    }
    const tag = 'v' + (action === 'publish' ? to : from)
    if (confirm !== tag) throw Error('원격 변경에는 --confirm ' + tag + ' 입력이 필요합니다.')
    if (/^0\.0\.[0-4]$/.test(from) && !fullOnly) throw Error('0.0.4 이전 공개판과 0.0.4는 전체 ZIP만 사용합니다. --full-only를 지정하세요.')
  }
  return { action, to, from, confirm, sparkle, fullOnly }
}

function report(files) {
  for (const file of files) {
    if (!file.name.endsWith('.sha256')) console.log(`${file.name}  ${file.size} bytes  SHA-256 ${file.sha256}`)
  }
  const patch = files.find(file => file.name.endsWith('.delta'))
  if (patch) console.log('복원 및 검증 완료 · 전체 ZIP 대비 ' + ((1 - patch.size / files[0].size) * 100).toFixed(2) + '% 절감')
}

function main(args) {
  if (args.includes('--help')) return console.log(usage)
  const config = options(args)
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Apple Silicon Mac에서 실행하세요.')
  const pin = signing.readFingerprint()
  if (!pin) throw Error('배포본에는 기존 WWG 서명 인증서가 필요합니다. 임시 서명은 사용할 수 없습니다.')
  process.umask(0o022)
  temporary(work => {
    if (config.action === 'zip') return report([buildZip(work, config.to, pin)])
    const artifacts = prepare(work, config, pin)
    report(artifacts.files)
    if (config.action === 'publish' || config.action === 'cleanup') {
      remote(config, artifacts)
      const kind = parsedVersion(config.to).test ? '테스트' : '정규'
      console.log(config.action === 'publish' ? kind + ' 릴리스 게시 및 검증 완료' : '이전 릴리스 정리 완료 · 태그 유지')
    }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error('WWG 배포 작업 중단 · ' + error.message)
    process.exitCode = 1
  }
}
