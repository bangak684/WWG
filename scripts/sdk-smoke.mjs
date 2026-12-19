// 실제 SDK 확인: 이 Mac의 Claude 로그인으로 요청을 한 번 보낸다.
// 실행: node scripts/sdk-smoke.mjs
import { mkdtempSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'

const pathToClaudeCodeExecutable = execFileSync('/usr/bin/which', ['claude'], { encoding: 'utf8' }).trim()
const cwd = mkdtempSync(join(tmpdir(), 'wwg-smoke-'))
const seen = []
let model = null
let contextUsage = false

const q = query({
  prompt: '1+1은? 숫자만 답해.',
  options: {
    pathToClaudeCodeExecutable,
    cwd,
    env: { ...process.env, CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', CLAUDE_CODE_ENABLE_TASKS: '0', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    includePartialMessages: true,
    maxTurns: 1,
  },
})
const timer = setTimeout(() => { console.error('시간 초과(120초)'); q.close() }, 120_000)

try {
  for await (const msg of q) {
    const kind = msg.subtype ? `${msg.type}/${msg.subtype}` : msg.type
    const label = msg.subtype === 'session_state_changed' ? `${kind}(${msg.state})` : kind
    if (seen.at(-1) !== label) seen.push(label)
    if (msg.type === 'system' && msg.subtype === 'init') model = msg.model
    if (msg.type === 'assistant' && msg.context_usage) contextUsage = true
    if (msg.type === 'result') console.log('result:', msg.subtype, 'is_error:', msg.is_error, msg.subtype === 'success' ? `text: ${String(msg.result).slice(0, 80)}` : `errors: ${msg.errors?.join(' | ')}`)
  }
} catch (err) {
  console.error('오류:', err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  clearTimeout(timer)
}

console.log('model:', model)
console.log('assistant.context_usage:', contextUsage)
console.log('순서:', seen.join(' → '))
console.log('종류:', [...new Set(seen.map((s) => s.replace(/\(.*\)$/, '')))].sort().join(', '))
