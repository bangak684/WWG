import { canPatch, compareVersions, testFor } from '../../src/shared/update-version.ts'
import { existsSync, realpathSync } from 'node:fs'
import { parseArgs } from 'node:util'
import signing from '../sign-local.cjs'
import { buildZip } from './bundles.mjs'
import { current, deltaName, parsedVersion, temporary } from './files.mjs'
import { remote } from './github.mjs'
import { prepare } from './prepare.mjs'

const usage = `출시 전 정규 0.N.0 · 테스트 0.N.1, 0.N.2, … · 정식 출시 1.0.0
npm run release:zip
npm run release:delta -- --from X.Y.Z [--patch-from X.Y.Z] [--to X.Y.Z] [--sparkle 파일]
npm run release:verify -- [--to X.Y.Z] [--from X.Y.Z] [--patch-from X.Y.Z] [--sparkle 파일] [--published]
npm run release:publish -- --from X.Y.Z --confirm v새버전 [--full-only | --patch-from X.Y.Z] [--sparkle 파일] [--notes-from-tag]
npm run release:cleanup -- --from X.Y.Z --confirm v이전버전 [--full-only | --patch-from X.Y.Z] [--sparkle 파일]`

export function options([action, ...args], appVersion = current) {
  const local = action === 'delta' || action === 'verify'
  const github = action === 'publish' || action === 'cleanup'
  if (!local && !github && action !== 'zip') throw Error(usage)
  const string = { type: 'string' }
  const { values, tokens } = parseArgs({ args, tokens: true, options: {
    ...(local && { to: string }),
    ...(action === 'verify' && { published: { type: 'boolean' } }),
    ...(action === 'publish' && { 'notes-from-tag': { type: 'boolean' } }),
    ...(action !== 'zip' && { from: string, sparkle: string, 'patch-from': string }),
    ...(github && { confirm: string, 'full-only': { type: 'boolean' } }),
  } })
  const flags = tokens.filter(token => token.kind === 'option').map(token => token.name)
  if (flags.length !== new Set(flags).size) throw Error('배포 옵션을 중복 지정할 수 없습니다.')
  const { from, confirm, sparkle, 'full-only': fullOnly, 'patch-from': patchFrom } = values
  const target = parsedVersion(values.to ?? appVersion)
  const to = target.value
  if ((action === 'zip' || action === 'publish') && target.major === 0 && target.minor === 0) {
    throw Error('0.0.x는 기존 배포본 전용입니다. 테스트판은 현재 정규판의 마지막 번호를 올리세요.')
  }
  if (patchFrom !== undefined) {
    const source = parsedVersion(from)
    const local = parsedVersion(patchFrom)
    if (fullOnly || !testFor(source, local) || !canPatch(local, target) || compareVersions(target, local) <= 0) {
      throw Error('추가 패치는 직전 정규판에 속한 테스트판에서 다음 버전으로만 만들 수 있습니다.')
    }
  } else if (github && fullOnly) {
    const source = parsedVersion(from)
    if (source.major === 0 && target.major > 0 && to !== '1.0.0') throw Error('첫 정식 출시 버전은 1.0.0입니다.')
    if (compareVersions(target, source) <= 0) throw Error('이전 버전보다 높아야 합니다.')
  } else if (github || action === 'delta' || from !== undefined) deltaName(from, to)
  if (sparkle !== undefined && (!from || fullOnly || !sparkle)) throw Error('패치에 사용할 Sparkle 공식 압축 파일을 지정하세요.')
  if (github) {
    if (action === 'cleanup' && target.test !== parsedVersion(from).test) {
      throw Error('다른 채널의 릴리스를 삭제할 수 없습니다.')
    }
    if (action === 'publish' && !target.test && parsedVersion(from).test) {
      throw Error('정규판 게시 시 --from에는 직전 정규판을 지정하세요.')
    }
    if (action === 'publish' && target.test && parsedVersion(from).minor !== target.minor) {
      throw Error('테스트판은 같은 부 버전의 정규판 또는 직전 테스트판에서 시작하세요.')
    }
    const tag = 'v' + (action === 'publish' ? to : from)
    if (confirm !== tag) throw Error('원격 변경에는 --confirm ' + tag + ' 입력이 필요합니다.')
    if (/^0\.0\.[0-4]$/.test(from) && !fullOnly) throw Error('0.0.4 이전 공개판과 0.0.4는 전체 ZIP만 사용합니다. --full-only를 지정하세요.')
  }
  return { action, to, from, confirm, sparkle, fullOnly, patchFrom, published: values.published, tagNotes: values['notes-from-tag'] }
}

function report(files) {
  for (const file of files) {
    if (!file.name.endsWith('.sha256')) console.log(`${file.name}  ${file.size} bytes  SHA-256 ${file.sha256}`)
  }
  for (const patch of files.filter(file => file.name.endsWith('.delta'))) {
    console.log(patch.name + ' 복원 및 검증 완료 · 전체 ZIP 대비 ' + ((1 - patch.size / files[0].size) * 100).toFixed(2) + '% 절감')
  }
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
    if (config.published) {
      remote(config, artifacts)
      console.log('최신 공개 릴리스와 로컬 파일 대조 완료 · v' + config.to)
    }
    if (config.action === 'publish' || config.action === 'cleanup') {
      remote(config, artifacts)
      const kind = parsedVersion(config.to).test ? '테스트' : '정규'
      console.log(config.action === 'publish' ? kind + ' 릴리스 게시 및 검증 완료' : '이전 릴리스 정리 완료 · 태그 유지')
    }
  })
}

// macOS의 /var와 /private/var처럼 실행 경로와 실제 모듈 경로가 다를 수 있다.
const entry = process.argv[1]
if (import.meta.main ?? (entry && existsSync(entry) && realpathSync(entry) === import.meta.filename)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error('WWG 배포 작업 중단 · ' + error.message)
    process.exitCode = 1
  }
}
