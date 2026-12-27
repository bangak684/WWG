import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { canPatch } from '../../src/shared/update-version.ts'
import { checkCompatibility, compareTree, inspectBundle, loadBundle } from './bundles.mjs'
import { deltaName, describe, loadPair, parsedVersion, release, requireNew, save, zipName } from './files.mjs'
import { binaryDelta, checkFormat, checkSize } from './sparkle.mjs'

// --from은 직전 공개판이다. --patch-from은 공개 테스트판 또는 로컬 전환판이다.
export function patchSources({ from, to, patchFrom, fullOnly }) {
  if (!from || fullOnly) return []
  if (!patchFrom) return [from]
  return canPatch(parsedVersion(from), parsedVersion(to)) ? [from, patchFrom] : [patchFrom]
}

export function prepare(work, config, pin) {
  const { action, from, to, sparkle } = config
  const sources = patchSources(config)
  const { files, bundle: target } = loadBundle(work, to, pin)
  if (!sources.length) return { files, commit: target.commit }
  const [zip] = files
  let previous, extra
  // 로컬 전환판만 패치에 쓰더라도 공개판 ZIP과 GitHub의 대조는 유지한다.
  if (!sources.includes(from)) [previous] = loadPair(work, zipName(from))
  const patches = sources.map(version => {
    const name = deltaName(version, to)
    const create = action === 'delta' || (action === 'publish' && !existsSync(join(release, name)))
    if (create) requireNew(name)
    return { version, name, create }
  })
  const tool = binaryDelta(work, sparkle)
  for (const item of patches) {
    const { version, name, create } = item
    const { files: [original], bundle: source } = loadBundle(work, version, pin)
    if (version === from) previous = original
    if (version === config.patchFrom) extra = original
    checkCompatibility(source, target)
    const dir = join(work, 'restored-' + version)
    mkdirSync(dir)
    let patch
    if (create) {
      const path = join(dir, name)
      execFileSync(tool, ['create', '--version', '4', '--compression', 'lzma', source.app, target.app, path])
      patch = describe(path)
    } else {
      item.pair = loadPair(work, name)
      patch = item.pair[0]
    }
    checkSize(patch, zip)
    checkFormat(execFileSync(tool, ['info', patch.path], { encoding: 'utf8' }))
    const app = join(dir, 'WWG.app')
    execFileSync(tool, ['apply', source.app, app, patch.path])
    compareTree(target.tree, inspectBundle(app, to, pin).tree)
    item.patch = patch
  }
  // 두 번째 출발점의 복원이 실패해도 첫 번째 패치만 남지 않게 한다.
  for (const { name, create, patch, pair } of patches) {
    if (create) {
      save(patch)
      const saved = loadPair(work, name)
      if (saved[0].sha256 !== patch.sha256) throw Error('검증 후 패치가 변경되었습니다.')
      files.push(...saved)
    } else {
      files.push(...pair)
    }
  }
  return { files, previous, extra, commit: target.commit }
}
