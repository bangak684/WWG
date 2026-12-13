import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type { LibraryItem } from '../shared/types'

// 스킬·플러그인 라이브러리. 설치할 때 짧은 요약을 만들어 두고, 에이전트의 프롬프트에는 그 요약만 넣는다.
// 본문은 에이전트가 필요할 때만 불러온다(Claude는 load_skill 도구, ACP 에이전트는 파일 경로).
//
// 스킬: SKILL.md(앞머리에 name, description, when_to_use)가 있는 폴더. Claude Code 스킬과 같은 모양이다
// 플러그인: .claude-plugin/plugin.json이 있는 폴더, 또는 skills/*/SKILL.md만 모아 둔 폴더.
//   안의 skills/*/SKILL.md와 commands/*.md가 항목이 되고, `플러그인:항목`으로 불러온다

export const SUMMARY_MAX = 160
export const WHEN_MAX = 120
export const CATALOG_MAX = 6000 // 넘으면 남은 것은 이름만 적는다
export const BODY_MAX = 100_000 // 한 번에 돌려주는 본문 글자 수
const COPY_MAX_FILES = 2000
const COPY_MAX_BYTES = 20 * 1024 * 1024
const SKIP = new Set(['.git', 'node_modules', '.DS_Store'])
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const INDEX_FILE = 'WWG-INDEX.md' // 플러그인마다 만들어 두는 항목 목록. ACP 에이전트가 읽는다

type Frontmatter = Record<string, string>

// SKILL.md 앞머리(--- 사이)의 `키: 값`만 읽는다. 따옴표, 여러 줄(| >), 들여쓴 이어지는 줄을 받는다
export function parseFrontmatter(text: string): { meta: Frontmatter; body: string } {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!m) return { meta: {}, body: text }
  const meta: Frontmatter = {}
  let key: string | null = null
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (kv) {
      key = kv[1].toLowerCase().replace(/-/g, '_')
      const v = kv[2].trim()
      meta[key] = /^[|>][+-]?$/.test(v) ? '' : v.replace(/^(['"])(.*)\1$/, '$2')
    } else if (key && /^\s+\S/.test(line)) {
      meta[key] = `${meta[key]} ${line.trim()}`.trim()
    } else if (line.trim()) {
      key = null // 목록이나 중첩된 값은 읽지 않는다
    }
  }
  return { meta, body: text.slice(m[0].length) }
}

// 공백을 모으고 max 글자 안에서 문장 끝이나 낱말 끝으로 자른다
export function shorten(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max - 1)
  const sentence = cut.search(/[.!?。](?=\s[^.!?。]*$)/)
  if (sentence >= max / 2) return cut.slice(0, sentence + 1)
  const space = cut.lastIndexOf(' ')
  return `${(space >= max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, '')}…`
}

// 설명에서 요약과 '쓸 때'를 나눈다. "Use when ..." 같은 문장이 있으면 그것이 '쓸 때'가 된다
const WHEN = /^(?:use (?:this(?: skill)? |it )?when|triggers? (?:on|when)|trigger when)\b/i
export function summaryOf(meta: Frontmatter, body: string): { summary: string; whenToUse?: string } {
  let description = (meta.description ?? '').trim()
  let when = (meta.when_to_use ?? '').trim()
  if (!when) {
    const sentences = description.match(/[^.!?]+(?:[.!?]+|$)/g)?.map((x) => x.trim()) ?? []
    const hit = sentences.find((x) => WHEN.test(x))
    if (hit && sentences.length > 1) {
      when = hit
      description = sentences.filter((x) => x !== hit).join(' ')
    }
  }
  if (!description) {
    // 설명이 없으면 본문의 첫 문단을 쓴다
    description = body.split(/\r?\n\s*\r?\n/).map((p) => p.replace(/^#+\s.*$/gm, '').trim()).find((p) => p && !p.startsWith('```')) ?? ''
  }
  const summary = shorten(description, SUMMARY_MAX)
  const whenToUse = when ? shorten(when.replace(/^use (?:this(?: skill)? |it )?when\s*/i, ''), WHEN_MAX) : ''
  return whenToUse ? { summary, whenToUse } : { summary }
}

export const toName = (raw: string): string => raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 64)

type Inspected = Omit<LibraryItem, 'installedAt' | 'source'>

function readText(file: string): string {
  return readFileSync(file, 'utf8')
}

function inspectSkill(dir: string, fallbackName: string): Inspected {
  const { meta, body } = parseFrontmatter(readText(join(dir, 'SKILL.md')))
  const name = toName(meta.name || fallbackName)
  if (!NAME.test(name)) throw new Error('스킬 이름을 정할 수 없습니다. SKILL.md 앞머리에 name을 적어 주세요.')
  return { kind: 'skill', name, ...summaryOf(meta, body), entry: 'SKILL.md', items: [] }
}

function pluginItems(dir: string): LibraryItem['items'] {
  const items: LibraryItem['items'] = []
  const seen = new Set<string>()
  const add = (name: string, entry: string, kind: 'skill' | 'command') => {
    const n = toName(name)
    if (!NAME.test(n) || seen.has(n)) return
    seen.add(n)
    const { meta, body } = parseFrontmatter(readText(join(dir, entry)))
    items.push({ name: n, kind, summary: summaryOf(meta, body).summary, entry })
  }
  const list = (sub: string) => {
    try {
      return readdirSync(join(dir, sub), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    } catch {
      return []
    }
  }
  for (const d of list('skills')) {
    if (d.isDirectory() && existsSync(join(dir, 'skills', d.name, 'SKILL.md'))) {
      const { meta } = parseFrontmatter(readText(join(dir, 'skills', d.name, 'SKILL.md')))
      add(meta.name || d.name, join('skills', d.name, 'SKILL.md'), 'skill')
    }
  }
  for (const f of list('commands')) if (f.isFile() && f.name.endsWith('.md')) add(f.name.slice(0, -3), join('commands', f.name), 'command')
  return items
}

// 설치할 폴더가 스킬인지 플러그인인지 보고 요약을 만든다
export function inspect(dir: string): Inspected {
  const folder = basename(resolve(dir))
  if (existsSync(join(dir, 'SKILL.md'))) return inspectSkill(dir, folder)
  const manifestFile = join(dir, '.claude-plugin', 'plugin.json')
  const hasManifest = existsSync(manifestFile)
  const items = pluginItems(dir)
  if (!hasManifest && !items.some((i) => i.kind === 'skill')) throw new Error('SKILL.md나 .claude-plugin/plugin.json이 있는 폴더를 골라 주세요.')
  let manifest: Record<string, unknown> = {}
  if (hasManifest) {
    try {
      manifest = JSON.parse(readText(manifestFile)) as Record<string, unknown>
    } catch {
      throw new Error('.claude-plugin/plugin.json을 읽을 수 없습니다.')
    }
  }
  const name = toName(typeof manifest.name === 'string' ? manifest.name : folder)
  if (!NAME.test(name)) throw new Error('플러그인 이름을 정할 수 없습니다. plugin.json에 name을 적어 주세요.')
  const readme = ['README.md', 'readme.md'].find((f) => existsSync(join(dir, f)))
  const description = typeof manifest.description === 'string' ? manifest.description : ''
  const { summary, whenToUse } = summaryOf({ description }, readme ? readText(join(dir, readme)) : '')
  return { kind: 'plugin', name, summary: summary || `${items.length}개 항목`, ...(whenToUse ? { whenToUse } : {}), entry: INDEX_FILE, items }
}

// 링크는 따라가지 않고 건너뛴다. 라이브러리 밖의 파일이 에이전트에게 읽히지 않게 한다
function copyTree(src: string, dest: string): void {
  let files = 0
  let bytes = 0
  const walk = (from: string, to: string) => {
    mkdirSync(to, { recursive: true })
    for (const d of readdirSync(from, { withFileTypes: true })) {
      if (SKIP.has(d.name) || d.isSymbolicLink()) continue
      const a = join(from, d.name)
      const b = join(to, d.name)
      if (d.isDirectory()) walk(a, b)
      else if (d.isFile()) {
        files++
        bytes += lstatSync(a).size
        if (files > COPY_MAX_FILES || bytes > COPY_MAX_BYTES) throw new Error('폴더가 너무 큽니다 (파일 2000개, 20MB까지).')
        copyFileSync(a, b)
      }
    }
  }
  walk(src, dest)
}

// base를 주면 항목 파일을 절대 경로로 적는다(파일로 남겨 ACP 에이전트가 읽는 목록)
function indexText(item: LibraryItem, base?: string): string {
  const lines = [`# ${item.name}`, '', item.summary, ...(item.whenToUse ? ['', `Use when: ${item.whenToUse}`] : []), '']
  if (item.items.length) {
    lines.push(base ? 'Items. Read the file of the one the task needs:' : `Items. Load the one the task needs with mcp__wwg__load_skill as \`${item.name}:<item>\`:`, '')
    for (const i of item.items) lines.push(`- ${i.name} (${i.kind}): ${i.summary}${base ? ` File: ${join(base, i.entry)}` : ''}`)
  }
  return lines.join('\n') + '\n'
}

export type Library = {
  root: string
  list(): LibraryItem[]
  // 같은 이름이 이미 있으면 그 항목을 돌려준다(덮어쓸지 묻는 데 쓴다)
  peek(src: string): { item: Inspected; existing: LibraryItem | null }
  install(src: string): LibraryItem
  remove(name: string): void
  dirOf(item: LibraryItem): string
  catalog(mode: 'tool' | 'file'): string
  load(name: string): string
  readFile(name: string, path: string): string
}

export function createLibrary(root: string, now: () => number = Date.now): Library {
  const indexFile = join(root, 'library.json')
  let items: LibraryItem[] | null = null
  const all = (): LibraryItem[] => {
    if (items) return items
    try {
      const list = (JSON.parse(readText(indexFile)) as { items?: unknown }).items
      items = Array.isArray(list) ? list.filter((i): i is LibraryItem => typeof i?.name === 'string' && NAME.test(i.name) && (i.kind === 'skill' || i.kind === 'plugin') && typeof i.summary === 'string' && typeof i.entry === 'string' && Array.isArray(i.items)) : []
    } catch {
      items = []
    }
    return items
  }
  const save = (next: LibraryItem[]) => {
    items = next
    mkdirSync(root, { recursive: true })
    writeFileSync(`${indexFile}.tmp`, JSON.stringify({ items: next }, null, 2))
    renameSync(`${indexFile}.tmp`, indexFile)
  }
  const dirOf = (item: Pick<LibraryItem, 'kind' | 'name'>) => join(root, `${item.kind}s`, item.name)
  const find = (name: string) => all().find((i) => i.name === name)

  // 이름이 가리키는 항목과 그 본문 파일. `플러그인:항목`이면 플러그인 안의 항목이다
  const resolveName = (name: string): { item: LibraryItem; base: string; entry: string } => {
    const [top, sub] = name.trim().split(':', 2)
    const item = find(toName(top ?? ''))
    if (!item) throw new Error(`Unknown skill or plugin: ${name}. Installed: ${all().map((i) => i.name).join(', ') || '(none)'}`)
    if (sub === undefined || sub === '') return { item, base: dirOf(item), entry: item.entry }
    const child = item.items.find((i) => i.name === toName(sub))
    if (!child) throw new Error(`${item.name} has no item ${sub}. Items: ${item.items.map((i) => i.name).join(', ') || '(none)'}`)
    return { item, base: dirOf(item), entry: child.entry }
  }

  // 라이브러리 항목 폴더 안의 파일만 읽는다. 바깥을 가리키면 거부한다
  const safePath = (base: string, rel: string): string => {
    const full = resolve(base, rel)
    const real = realpathSync(full)
    const realBase = realpathSync(base)
    if (real !== realBase && !real.startsWith(realBase + sep)) throw new Error('That path is outside this skill.')
    return real
  }
  const capped = (text: string) => (text.length > BODY_MAX ? `${text.slice(0, BODY_MAX)}\n\n[truncated at ${BODY_MAX} characters]` : text)

  const filesUnder = (dir: string, skip: string): string[] => {
    const out: string[] = []
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.isFile() && p !== skip) out.push(relative(dir, p))
        if (out.length >= 50) return
      }
    }
    walk(dir)
    return out.sort()
  }

  return {
    root,
    list: () => all(),
    dirOf,
    peek(src) {
      const item = inspect(src)
      return { item, existing: find(item.name) ?? null }
    },
    install(src) {
      const info = inspect(src)
      const item: LibraryItem = { ...info, installedAt: now(), source: resolve(src) }
      const dest = dirOf(item)
      const staging = `${dest}.installing`
      rmSync(staging, { recursive: true, force: true })
      try {
        copyTree(src, staging)
        if (item.kind === 'plugin') writeFileSync(join(staging, INDEX_FILE), indexText(item, dest))
        rmSync(dest, { recursive: true, force: true })
        mkdirSync(dirname(dest), { recursive: true })
        renameSync(staging, dest)
      } catch (err) {
        rmSync(staging, { recursive: true, force: true })
        throw err
      }
      // 같은 이름은 새것으로 바꾼다. 다른 종류의 같은 이름도 하나만 둔다
      const old = all().find((i) => i.name === item.name && i.kind !== item.kind)
      if (old) rmSync(dirOf(old), { recursive: true, force: true })
      save([...all().filter((i) => i.name !== item.name), item].sort((a, b) => a.name.localeCompare(b.name)))
      return item
    },
    remove(name) {
      const item = find(name)
      if (!item) return
      rmSync(dirOf(item), { recursive: true, force: true })
      save(all().filter((i) => i !== item))
    },
    // 프롬프트에 들어가는 요약 목록. 비어 있으면 빈 글이다
    catalog(mode) {
      const list = all()
      if (!list.length) return ''
      const how =
        mode === 'tool'
          ? 'When a task matches one, call the mcp__wwg__load_skill tool with its name to get the full instructions, then follow them. Use mcp__wwg__read_skill_file for files the instructions mention.'
          : 'When a task matches one, read its file with your file-reading tool to get the full instructions, then follow them.'
      const head = ['# WWG library', `Installed skills and plugins, summarized to save context. ${how} Do not load one the task does not need.`, '']
      const lines: string[] = []
      let used = head.join('\n').length
      const rest: string[] = []
      for (const i of list) {
        const names = i.items.map((c) => c.name)
        const inner = i.kind === 'plugin' && names.length ? ` Items: ${names.slice(0, 12).join(', ')}${names.length > 12 ? `, +${names.length - 12} more` : ''}.` : ''
        const where = mode === 'file' ? ` File: ${join(dirOf(i), i.entry)}` : ''
        const line = `- ${i.name} (${i.kind}): ${i.summary}${i.whenToUse ? ` Use when: ${i.whenToUse}` : ''}${inner}${where}`
        if (used + line.length + 1 > CATALOG_MAX) rest.push(i.name)
        else {
          lines.push(line)
          used += line.length + 1
        }
      }
      if (rest.length) lines.push(`- Also installed (load by name for details): ${rest.join(', ')}`)
      return [...head, ...lines].join('\n')
    },
    load(name) {
      const { item, base, entry } = resolveName(name)
      const file = safePath(base, entry)
      const isPluginIndex = entry === INDEX_FILE && item.kind === 'plugin'
      const text = isPluginIndex ? indexText(item) : parseFrontmatter(readText(file)).body.trim()
      const dir = isPluginIndex ? base : dirname(file)
      const others = isPluginIndex ? [] : filesUnder(dir, file)
      const extra = others.length ? `\n\n---\nOther files (read with mcp__wwg__read_skill_file, skill "${item.name}" and one of these paths):\n${others.map((f) => `- ${join(relative(realpathSync(base), dir), f)}`).join('\n')}` : '' // dir은 심볼릭 링크를 푼 경로라 base도 풀어서 잰다
      return capped(text + extra)
    },
    readFile(name, path) {
      const { base } = resolveName(name.split(':')[0] ?? name)
      return capped(readText(safePath(base, path)))
    },
  }
}
