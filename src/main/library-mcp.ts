import { WWG_VERSION } from '../shared/version'
import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type { Library } from './library'

export const LIBRARY_SERVER = 'wwg'
// 라이브러리를 읽기만 하는 WWG 자신의 도구다. 이 둘만 묻지 않고 허용한다(사용자 설정의 다른 권한은 그대로다)
export const LIBRARY_TOOLS = [`mcp__${LIBRARY_SERVER}__load_skill`, `mcp__${LIBRARY_SERVER}__read_skill_file`]

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })
const failed = (err: unknown) => ({ ...text(err instanceof Error ? err.message : String(err)), isError: true })

// Claude 세션에 붙이는 프로세스 안 MCP 서버. 프롬프트에는 요약만 있고, 본문은 이 도구로 필요할 때 읽는다.
// 실행마다 새로 만든다. 서버 하나를 여러 query가 함께 쓰지 않는다
export function libraryServer(library: Pick<Library, 'load' | 'readFile'>): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: LIBRARY_SERVER,
    version: WWG_VERSION,
    alwaysLoad: true, // 도구 검색 뒤로 미루지 않는다. 도구 두 개라 짧다
    tools: libraryTools(library),
  })
}

export function libraryTools(library: Pick<Library, 'load' | 'readFile'>) {
  return [
    tool(
      'load_skill',
      'Load the full instructions of a skill or plugin from the WWG library listed in the system prompt. For an item inside a plugin, use "plugin:item".',
      { skill: z.string().describe('Name from the WWG library, e.g. "pdf" or "superpowers:brainstorming"') },
      async ({ skill }) => {
        try {
          return text(library.load(skill))
        } catch (err) {
          return failed(err)
        }
      },
      { annotations: { readOnlyHint: true } },
    ),
    tool(
      'read_skill_file',
      'Read another file of an installed WWG skill or plugin, such as a reference or script that its instructions mention.',
      { skill: z.string().describe('Skill or plugin name'), path: z.string().describe('Path relative to the skill or plugin folder, as listed by load_skill') },
      async ({ skill, path }) => {
        try {
          return text(library.readFile(skill, path))
        } catch (err) {
          return failed(err)
        }
      },
      { annotations: { readOnlyHint: true } },
    ),
  ]
}
