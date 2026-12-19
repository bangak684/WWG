import type { LibraryItem } from './types'

// 입력창에서 '$'를 누르면 라이브러리의 스킬·플러그인을 멘션으로 고른다.
// 고른 이름은 글 안에 그대로 남고, CLI마다 알맞은 형태로 안내를 덧붙인다.

export type SkillRef = { name: string; kind: 'skill' | 'plugin' | 'command'; summary: string }

const MENTION = /(^|[\s(])[$＄]([A-Za-z0-9][A-Za-z0-9._-]{0,63}(?::[A-Za-z0-9][A-Za-z0-9._-]{0,63})?)/g

export function librarySkills(items: LibraryItem[]): SkillRef[] {
  const out: SkillRef[] = []
  for (const item of items) {
    if (item.kind === 'plugin') {
      for (const sub of item.items) out.push({ name: `${item.name}:${sub.name}`, kind: sub.kind, summary: sub.summary || item.summary })
      if (!item.items.length) out.push({ name: item.name, kind: 'plugin', summary: item.summary })
    } else out.push({ name: item.name, kind: 'skill', summary: item.summary })
  }
  return out
}

// 글에 나온 멘션 중 실제로 설치된 스킬만, 처음 나온 순서대로
export function mentionedSkills(text: string, known: SkillRef[]): SkillRef[] {
  const byName = new Map(known.map((s) => [s.name, s]))
  const found: SkillRef[] = []
  for (const match of text.matchAll(MENTION)) {
    const skill = byName.get(match[2])
    if (skill && !found.includes(skill)) found.push(skill)
  }
  return found
}

// '$' 뒤에 이어지는 부분. 입력창에서 자동완성 후보를 고를 때 쓴다
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const match = /(^|[\s(])[$＄]([A-Za-z0-9._:-]*)$/.exec(before)
  if (!match) return null
  return { start: caret - match[2].length - 1, query: match[2] }
}

export function skillMatches(skills: SkillRef[], query: string): SkillRef[] {
  const q = query.toLowerCase()
  if (!q) return skills
  return skills.filter((s) => s.name.toLowerCase().includes(q) || s.summary.toLowerCase().includes(q))
}

export function insertSkill(text: string, caret: number, name: string): { text: string; caret: number } {
  const at = mentionAt(text, caret)
  const start = at ? at.start : caret
  const rest = text.slice(caret)
  const space = rest.startsWith(' ') ? '' : ' '
  const next = text.slice(0, start) + '$' + name + space + rest
  return { text: next, caret: start + name.length + 2 }
}

// CLI에 보낼 안내. Claude는 도구로 본문을 불러오고, ACP 에이전트는 파일에서 읽는다
export function skillIntro(skills: SkillRef[], mode: 'tool' | 'file'): string {
  if (!skills.length) return ''
  const lines = skills.map((s) =>
    mode === 'tool'
      ? `- ${s.name}: call mcp__wwg__load_skill with skill "${s.name}" and follow it.`
      : `- ${s.name}: read the installed skill file (see the WWG library list above) and follow it.`)
  return ['The user mentioned these installed skills in the message. Load and follow them:', ...lines].join('\n')
}

export type { LibraryItem }
