import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { CATALOG_MAX, createLibrary, INDEX_FILE, inspect, parseFrontmatter, shorten, SUMMARY_MAX, summaryOf } from './library'
import { libraryServer, libraryTools } from './library-mcp'

const temps: string[] = []
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true })
})
function temp(): string {
  const t = mkdtempSync(join(tmpdir(), 'wwg-lib-'))
  temps.push(t)
  return t
}
function write(root: string, files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

const PDF_SKILL = `---
name: PDF Tools
description: "Extract text and tables from PDF files, fill forms and merge documents. Use when the user works with PDF files."
---

# PDF

Run \`python scripts/extract.py\` first. See reference.md for forms.
`

function pdfSource(): string {
  return write(temp(), { 'SKILL.md': PDF_SKILL, 'reference.md': '# Forms\nFill fields.', 'scripts/extract.py': 'print(1)', '.git/HEAD': 'ref', 'node_modules/x/index.js': '1' })
}

function pluginSource(): string {
  return write(temp(), {
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'superpowers', description: 'Core skills for planning, testing and debugging.' }),
    'skills/brainstorming/SKILL.md': '---\nname: brainstorming\ndescription: >\n  Turn a rough idea into a design\n  through questions.\n---\nAsk one question at a time.',
    'skills/tdd/SKILL.md': '---\nname: tdd\ndescription: Write the test first.\n---\nRed, green, refactor.',
    'commands/plan.md': '---\ndescription: Write an implementation plan\n---\nWrite the plan.',
  })
}

test('앞머리의 따옴표, 여러 줄, 하이픈 키를 읽는다', () => {
  const { meta, body } = parseFrontmatter('---\nname: "a b"\ndescription: |\n  first line\n  second line\nwhen-to-use: when x\ntags:\n  - one\n---\n본문')
  expect(meta).toEqual({ name: 'a b', description: 'first line second line', when_to_use: 'when x', tags: '- one' })
  expect(body).toBe('본문')
  expect(parseFrontmatter('앞머리 없음').meta).toEqual({})
})

test('요약은 짧게 자르고 "Use when" 문장을 쓸 때로 뗀다', () => {
  expect(summaryOf({ description: 'Extract text from PDFs. Use when the user works with PDF files.' }, '')).toEqual({ summary: 'Extract text from PDFs.', whenToUse: 'the user works with PDF files.' })
  expect(summaryOf({ description: 'Tidy notes.', when_to_use: 'notes are messy' }, '')).toEqual({ summary: 'Tidy notes.', whenToUse: 'notes are messy' })
  expect(summaryOf({}, '# 제목\n\n본문 첫 문단이다.\n\n둘째 문단')).toEqual({ summary: '본문 첫 문단이다.' })
  const long = shorten('word '.repeat(100), SUMMARY_MAX)
  expect(long.length).toBeLessThanOrEqual(SUMMARY_MAX)
  expect(long.endsWith('…')).toBe(true)
})

test('스킬과 플러그인을 알아보고, 아무것도 아니면 거부한다', () => {
  expect(inspect(pdfSource())).toMatchObject({ kind: 'skill', name: 'pdf-tools', summary: 'Extract text and tables from PDF files, fill forms and merge documents.', whenToUse: 'the user works with PDF files.', entry: 'SKILL.md' })
  const plugin = inspect(pluginSource())
  expect(plugin).toMatchObject({ kind: 'plugin', name: 'superpowers', summary: 'Core skills for planning, testing and debugging.', entry: INDEX_FILE })
  expect(plugin.items).toEqual([
    { name: 'brainstorming', kind: 'skill', summary: 'Turn a rough idea into a design through questions.', entry: join('skills', 'brainstorming', 'SKILL.md') },
    { name: 'tdd', kind: 'skill', summary: 'Write the test first.', entry: join('skills', 'tdd', 'SKILL.md') },
    { name: 'plan', kind: 'command', summary: 'Write an implementation plan', entry: join('commands', 'plan.md') },
  ])
  // 매니페스트 없이 skills/만 모아 둔 폴더도 플러그인이다
  const bundle = write(temp(), { 'skills/a/SKILL.md': '---\nname: a\ndescription: A.\n---\n' })
  expect(inspect(bundle)).toMatchObject({ kind: 'plugin', items: [{ name: 'a' }] })
  expect(() => inspect(write(temp(), { 'README.md': 'hi' }))).toThrow('SKILL.md')
})

test('설치는 복사하고 요약을 남긴다. .git, node_modules, 링크는 가져오지 않는다', () => {
  const src = pdfSource()
  const secret = write(temp(), { 'id_rsa': 'secret' })
  symlinkSync(join(secret, 'id_rsa'), join(src, 'key'))
  const lib = createLibrary(temp(), () => 42)
  const item = lib.install(src)
  const dir = lib.dirOf(item)
  expect(existsSync(join(dir, 'SKILL.md'))).toBe(true)
  expect(existsSync(join(dir, 'scripts', 'extract.py'))).toBe(true)
  expect(existsSync(join(dir, '.git'))).toBe(false)
  expect(existsSync(join(dir, 'node_modules'))).toBe(false)
  expect(existsSync(join(dir, 'key'))).toBe(false)
  expect(item).toMatchObject({ name: 'pdf-tools', installedAt: 42, source: src })
  // 다시 읽어도 같다
  expect(createLibrary(lib.root).list()).toEqual([item])
  // 원본을 고쳐도 설치한 것은 그대로다
  writeFileSync(join(src, 'SKILL.md'), '---\nname: pdf-tools\ndescription: 바뀜\n---\n')
  expect(lib.load('pdf-tools')).toContain('Run `python scripts/extract.py` first.')
})

test('같은 이름을 다시 설치하면 바꾸고, 지우면 파일도 지운다', () => {
  const lib = createLibrary(temp())
  const first = lib.install(pdfSource())
  expect(lib.peek(pdfSource()).existing?.name).toBe('pdf-tools')
  const changed = write(temp(), { 'SKILL.md': '---\nname: pdf-tools\ndescription: Newer.\n---\nnew body' })
  lib.install(changed)
  expect(lib.list()).toHaveLength(1)
  expect(lib.list()[0].summary).toBe('Newer.')
  expect(existsSync(join(lib.dirOf(first), 'reference.md'))).toBe(false)
  lib.remove('pdf-tools')
  expect(lib.list()).toEqual([])
  expect(existsSync(lib.dirOf(first))).toBe(false)
})

test('프롬프트에는 요약만 들어가고 본문은 들어가지 않는다', () => {
  const lib = createLibrary(temp())
  expect(lib.catalog('tool')).toBe('')
  lib.install(pdfSource())
  lib.install(pluginSource())
  const tool = lib.catalog('tool')
  expect(tool).toContain('mcp__wwg__load_skill')
  expect(tool).toContain('- pdf-tools (skill): Extract text and tables from PDF files, fill forms and merge documents. Use when: the user works with PDF files.')
  expect(tool).toContain('- superpowers (plugin): Core skills for planning, testing and debugging. Items: brainstorming, tdd, plan.')
  expect(tool).not.toContain('Run `python')
  expect(tool).not.toContain('Ask one question')
  expect(tool).not.toContain(lib.root)
  // ACP 에이전트는 파일 경로를 받아 직접 읽는다
  const file = lib.catalog('file')
  expect(file).toContain(`File: ${join(lib.root, 'skills', 'pdf-tools', 'SKILL.md')}`)
  expect(file).toContain(`File: ${join(lib.root, 'plugins', 'superpowers', INDEX_FILE)}`)
  expect(readFileSync(join(lib.root, 'plugins', 'superpowers', INDEX_FILE), 'utf8')).toContain(`File: ${join(lib.root, 'plugins', 'superpowers', 'skills', 'tdd', 'SKILL.md')}`)
})

test('많이 설치하면 목록이 정해진 길이를 넘지 않고 나머지는 이름만 적는다', () => {
  const lib = createLibrary(temp())
  for (let i = 0; i < 80; i++) lib.install(write(temp(), { 'SKILL.md': `---\nname: skill-${String(i).padStart(2, '0')}\ndescription: ${'long words '.repeat(14)}\n---\n` }))
  const text = lib.catalog('tool')
  expect(text.length).toBeLessThanOrEqual(CATALOG_MAX + 1000)
  expect(text).toContain('Also installed (load by name for details):')
  expect(text).toContain('skill-79')
})

test('불러오기는 본문과 다른 파일 목록을 주고, 플러그인은 항목 목록부터 준다', () => {
  const lib = createLibrary(temp())
  lib.install(pdfSource())
  lib.install(pluginSource())
  const body = lib.load('pdf-tools')
  expect(body.startsWith('# PDF')).toBe(true)
  expect(body).not.toContain('description:')
  expect(body).toContain('- reference.md')
  expect(body).toContain(`- ${join('scripts', 'extract.py')}`)
  expect(lib.readFile('pdf-tools', 'reference.md')).toBe('# Forms\nFill fields.')

  const index = lib.load('superpowers')
  expect(index).toContain('- tdd (skill): Write the test first.')
  expect(index).toContain('superpowers:<item>')
  expect(index).not.toContain('Red, green')
  expect(lib.load('superpowers:tdd')).toBe('Red, green, refactor.')
  expect(lib.load('superpowers:plan')).toBe('Write the plan.')
  expect(() => lib.load('superpowers:nope')).toThrow('Items: brainstorming, tdd, plan')
  expect(() => lib.load('nope')).toThrow('Installed: pdf-tools, superpowers')
})

test('항목 폴더 밖의 파일은 읽지 않는다', () => {
  const lib = createLibrary(temp())
  lib.install(pdfSource())
  lib.install(pluginSource())
  expect(() => lib.readFile('pdf-tools', '../../library.json')).toThrow('outside')
  expect(() => lib.readFile('pdf-tools', '/etc/hosts')).toThrow('outside')
  expect(() => lib.readFile('pdf-tools', `../../plugins/superpowers/${INDEX_FILE}`)).toThrow('outside')
})

test('WWG 도구가 라이브러리를 읽어 돌려주고, 실패는 오류 결과로 준다', async () => {
  const lib = createLibrary(temp())
  lib.install(pdfSource())
  expect(libraryServer(lib)).toMatchObject({ type: 'sdk', name: 'wwg' })
  const [load, read] = libraryTools(lib)
  expect(load.name).toBe('load_skill')
  const ok = await load.handler({ skill: 'pdf-tools' } as never, {})
  expect(ok.isError).toBeUndefined()
  expect((ok.content[0] as { text: string }).text).toContain('# PDF')
  const bad = await load.handler({ skill: 'nope' } as never, {})
  expect(bad.isError).toBe(true)
  const file = await read.handler({ skill: 'pdf-tools', path: 'reference.md' } as never, {})
  expect((file.content[0] as { text: string }).text).toBe('# Forms\nFill fields.')
})
