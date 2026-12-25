import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { canPatch } from '../../src/shared/update-version.ts'
import { checkCompatibility, compareTree, inspectBundle, loadBundle } from './bundles.mjs'
import { deltaName, describe, loadPair, parsedVersion, release, requireNew, save, zipName } from './files.mjs'
import { binaryDelta, checkFormat, checkSize } from './sparkle.mjs'

// --from은 GitHub에서 확인할 직전 공개판이다. --patch-from은 로컬 테스트판의 추가 출발점이다.
export function patchSources({ from, to, patchFrom, fullOnly }) {
  if (!from || fullOnly) return []
  if (!patchFrom) return [from]
  return canPatch(parsedVersion(from), parsedVersion(to)) ? [from, patchFrom] : [patchFrom]
}

export function prepare(work, config, pin) {
  const { action, from, to, sparkle } = config
  const sources = patchSources(config)
  const { files, bundle: target } = loadBundle(work, to, pin)
  if (!sources.length) return { files }
  const [zip] = files
  let previous
  // 로컬 전환판만 패치에 쓰더라도 공개판 ZIP과 GitHub의 대조는 유지한다.
  if (!sources.includes(from)) [previous] = loadPair(work, zipName(from))
  const tool = binaryDelta(work, sparkle)
  for (const version of sources) {
    const name = deltaName(version, to)
    const create = action === 'delta' || (action === 'publish' && !existsSync(join(release, name)))
    if (create) requireNew(name)
    const { files: [original], bundle: source } = loadBundle(work, version, pin)
    if (version === from) previous = original
    checkCompatibility(source, target)
    const dir = join(work, 'restored-' + version)
    mkdirSync(dir)
    let pair, patch
    if (create) {
      const path = join(dir, name)
      execFileSync(tool, ['create', '--version', '4', '--compression', 'lzma', source.app, target.app, path])
      patch = describe(path)
    } else {
      pair = loadPair(work, name)
      patch = pair[0]
    }
    checkSize(patch, zip)
    checkFormat(execFileSync(tool, ['info', patch.path], { encoding: 'utf8' }))
    const app = join(dir, 'WWG.app')
    execFileSync(tool, ['apply', source.app, app, patch.path])
    compareTree(target.tree, inspectBundle(app, to, pin).tree)
    if (create) {
      save(patch)
      pair = loadPair(work, name)
      if (pair[0].sha256 !== patch.sha256) throw Error('검증 후 패치가 변경되었습니다.')
    }
    files.push(...pair)
  }
  return { files, previous }
}
