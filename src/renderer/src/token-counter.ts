import { createIncrementalCounter } from 'gpt-tokenizer/encoding/o200k_base'

// 특수 토큰처럼 보이는 코드 조각도 일반 글로 센다. 조각 사이 경계에서 토큰이 합쳐질 수 있다.
export function textCounter() {
  const options = { disallowedSpecial: new Set<string>() }
  const sent = createIncrementalCounter(options)
  const reply = createIncrementalCounter(options)
  return ({ prompt, output }: { prompt: string; output: string }) => {
    const inputTokens = sent.update(prompt)
    const outputTokens = reply.update(output)
    return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens }
  }
}
