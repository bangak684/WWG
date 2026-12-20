// WWG가 띄운 dsh acp 프로세스에서만 실행된다. 원문은 하네스 밖으로 보내지 않는다.
import { createIncrementalCounter } from 'gpt-tokenizer/encoding/o200k_base'

export const name = 'wwg-live-meter'

function counts(u) {
  if (!u) return undefined
  const fields = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']
  return Object.fromEntries(fields.filter(k => Number.isSafeInteger(u[k]) && u[k] >= 0).map(k => [k, u[k]]))
}

export function apply(ctx) {
  const attempts = new WeakMap()
  // ACP와 같은 파이프를 사용해 마지막 사용량 알림이 prompt 응답보다 먼저 도착하게 한다.
  const notify = params => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: '_wwg/tokens', params }) + '\n')
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    try {
      const sessionId = agent.session.id
      const revision = frame.revision
      if (frame.type === 'start') {
        attempts.set(agent, { id: frame.attemptId, last: 0, counter: createIncrementalCounter({ disallowedSpecial: new Set() }) })
        notify({ sessionId, revision, kind: 'start', turn: frame.turn, step: frame.step })
        return
      }
      const state = attempts.get(agent)
      if (!state || state.id !== frame.attemptId) return
      if (frame.type === 'end') {
        attempts.delete(agent)
        const committed = frame.outcome.kind === 'committed'
        notify({ sessionId, revision, kind: 'end', seq: committed ? frame.outcome.seq : undefined,
          usage: committed ? state.usage : undefined, output: state.counter.count(), first: state.first, at: state.at })
        state.counter.reset()
        return
      }
      if (frame.type !== 'chunk') return
      const c = frame.chunk
      if (c.type === 'usage') { state.usage = counts(c.usage); return }
      const phase = c.type === 'text-delta' ? 'answer' : c.type === 'reasoning-delta' ? 'reasoning' : c.type === 'tool-call-delta' ? 'tool' : null
      const text = c.type === 'tool-call-delta' ? c.argumentsDelta : c.text
      if (!phase || typeof text !== 'string' || !text) return
      const output = state.counter.append(text)
      state.first ??= frame.time
      state.at = frame.time
      if (phase === state.phase && frame.time - state.last < 100) return
      state.phase = phase
      state.last = frame.time
      notify({ sessionId, revision, kind: 'sample', phase, output, at: frame.time })
    } catch {
      // 계측 실패로 추론이나 도구 실행을 중단하지 않는다.
      attempts.delete(agent)
    }
  }, { global: true })
}
