import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { checkCompatibility, compareTree, inspectBundle, loadBundle } from './bundles.mjs'
import { deltaName, describe, loadPair, requireNew, save } from './files.mjs'
import { binaryDelta, checkFormat, checkSize } from './sparkle.mjs'

// Always verify the actual ZIPs and re-apply an existing patch before publishing it.
export function prepare(work, { action, from, to, fullOnly, sparkle }, pin) {
  const create = action === 'delta'
  const name = from && !fullOnly ? deltaName(from, to) : null
  if (create) requireNew(name)
  const { files: zipFiles, bundle: target } = loadBundle(work, to, pin)
  const [zip] = zipFiles
  if (!name) return { files: zipFiles }

  const { files: [previous], bundle: source } = loadBundle(work, from, pin)
  checkCompatibility(source, target)
  const patchPath = join(work, name)
  const patchFiles = create ? [] : loadPair(work, name)
  if (!create) checkSize(patchFiles[0], zip)
  const tool = binaryDelta(work, sparkle)
  if (create) {
    execFileSync(tool, ['create', '--version', '4', '--compression', 'lzma', source.app, target.app, patchPath])
    patchFiles.push(describe(patchPath))
    checkSize(patchFiles[0], zip)
  }
  checkFormat(execFileSync(tool, ['info', patchPath], { encoding: 'utf8' }))
  const dir = join(work, 'restored')
  mkdirSync(dir)
  const app = join(dir, 'WWG.app')
  execFileSync(tool, ['apply', source.app, app, patchPath])
  const restored = inspectBundle(app, to, pin)
  compareTree(target.tree, restored.tree)
  if (create) save(patchFiles[0])
  return { files: [...zipFiles, ...patchFiles], previous }
}
