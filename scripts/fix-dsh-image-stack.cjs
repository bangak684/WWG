// dsh-acp 0.3.0-rc.2 overflows V8's regexp stack on multi-MiB images.
// Only patch the exact known package. Keep decoding and canonical round-trip checks.
// Run manually with --check (default), --apply, or --restore. Never run on app startup.
const fs = require('node:fs')
const path = require('node:path')
const { homedir } = require('node:os')
const { createHash, randomUUID } = require('node:crypto')

const mode = process.argv[2] ?? '--check'
if (process.argv.length > 3 || !['--check', '--apply', '--restore'].includes(mode)) {
  throw Error('node scripts/fix-dsh-image-stack.cjs [--check|--apply|--restore]')
}
const version = '0.3.0-rc.2'
const cli = fs.realpathSync(path.join(homedir(), '.npm-global/bin/dsh'))
const root = path.resolve(path.dirname(cli), '../node_modules/@deepseek-ai/dsh-acp')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
if (pkg.name !== '@deepseek-ai/dsh-acp' || pkg.version !== version) {
  throw Error('검증한 dsh-acp ' + version + ' 설치본에만 적용할 수 있습니다.')
}
const backups = path.resolve(__dirname, '../.superpowers/local-fixes/dsh-acp-' + version)
const hash = data => createHash('sha256').update(data).digest('hex')
function patch(source) {
  return source
    .replace('const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/',
      'const CANONICAL_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/')
    .replace('if (!CANONICAL_BASE64.test(block.data))',
      'if (block.data.length % 4 !== 0 || !CANONICAL_BASE64.test(block.data))')
}

// Check both files before any writes. Change the runtime entry point last.
const targets = [
  ['src/content.ts', '5c3ea6f1b62a1d8f8b68d94a3222123c851de55eae23d9d46e6885f505ecd75a', 'd0e8a147a518ceb0de0c041ec652066d4fd13d0c1a583ea12fbf2e1d03f176bc'],
  ['lib/index.js', '724a2e3858eb7c89be61f83e2f93d746e8174e5a0304f8501f6ba9d815281289', '8e6137cc5405019f0e307e674bd114a977ba004df5f667ca48d1142ea723c4f0']
].map(([name, original, fixed]) => {
  const file = path.join(root, name)
  if (!fs.lstatSync(file).isFile()) throw Error('일반 파일이 아닙니다. ' + file)
  const data = fs.readFileSync(file, 'utf8')
  const current = hash(data)
  if (current !== original && current !== fixed) throw Error('다른 변경 사항이 있습니다. ' + file)
  const backup = path.join(backups, name)
  console.log(name, current === fixed ? '수정됨' : '원본')
  return { file, backup, original, fixed, current, data }
})

function replaceFile(file, previous, next) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(tmp, next, { flag: 'wx', mode: fs.statSync(file).mode & 0o777 })
    if (fs.readFileSync(file, 'utf8') !== previous) throw Error('실행 도중 파일이 바뀌었습니다. ' + file)
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

if (mode === '--check') {
  if (targets.some(t => t.current !== t.fixed)) process.exitCode = 1
} else {
  const changes = []
  for (const t of targets) {
    if (mode === '--apply' && t.current === t.original && !fs.existsSync(t.backup)) {
      fs.mkdirSync(path.dirname(t.backup), { recursive: true, mode: 0o700 })
      fs.writeFileSync(t.backup, t.data, { flag: 'wx', mode: 0o600 })
    }
    const source = fs.readFileSync(t.backup, 'utf8')
    if (hash(source) !== t.original) throw Error('원본 백업 검증 실패. ' + t.backup)
    const next = mode === '--apply' ? patch(source) : source
    if (hash(next) !== (mode === '--apply' ? t.fixed : t.original)) throw Error('결과 검증 실패. ' + t.file)
    if (next !== t.data) changes.push({ ...t, next })
  }
  const done = []
  try {
    for (const t of changes) {
      replaceFile(t.file, t.data, t.next)
      done.push(t)
      if (fs.readFileSync(t.file, 'utf8') !== t.next) throw Error('쓰기 검증 실패. ' + t.file)
    }
  } catch (err) {
    for (const t of done.reverse()) replaceFile(t.file, t.next, t.data)
    throw err
  }
  console.log(mode, '변경한 파일', changes.length, '개 / 원본 백업', backups)
}
