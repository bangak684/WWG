import { readFileSync } from 'node:fs'
import { deepseekBalance, goLimits, type Parsed } from '../shared/limits'
import { loadJson, saveJson } from './json-file'
import type { LimitSource } from './limits'

const endpoints = {
  go: ['https://opencode.ai/inference/go/v1/usage', 'WWG_OPENCODE_GO_API_KEY', goLimits],
  deepseek: ['https://api.deepseek.com/user/balance', 'DEEPSEEK_API_KEY', deepseekBalance],
} as const

// Only dsh's plain refs scalars are accepted. Do not evaluate YAML tags or environment expressions.
function keyOf(file: string, field: string) {
  try {
    const refs = readFileSync(file, 'utf8').split(/^refs:\s*$/m)[1]?.split(/^\S/m)[0]
    return refs?.match(new RegExp('^  ' + field + ': +[\\x22\\x27]?([A-Za-z0-9_.-]{8,512})[\\x22\\x27]?\\s*$', 'm'))?.[1]
  } catch { return undefined }
}

export function balances(file: string, credentials: string, request = fetch) {
  const prefs = loadJson(file, (v): v is Record<string, boolean> => !!v && typeof v === 'object' && !Array.isArray(v), {})
  function source(id: keyof typeof endpoints, name: string): LimitSource {
    return { id, name, async read(): Promise<Parsed> {
      const enabled = prefs[id] === true
      const note = (note: string) => ({ enabled, plan: null, windows: [], note })
      if (!enabled) return note('자동 조회 꺼짐')
      const [url, field, parse] = endpoints[id]
      const key = keyOf(credentials, field)
      if (!key) return note('dsh에 저장된 키가 없습니다. dsh에서 이 계정을 연결하세요.')
      try {
        const r = await request(url, { headers: { Authorization: 'Bearer ' + key }, redirect: 'error', signal: AbortSignal.timeout(8000) })
        if (!r.ok) return note([401,403].includes(r.status) ? '키 또는 구독 상태를 확인하세요.' : '조회 실패 (HTTP ' + r.status + ')')
        return { enabled, ...parse(await r.json()) }
      } catch { return note('네트워크 연결 또는 응답 형식을 확인하세요.') }
    } }
  }
  return {
    sources: [source('deepseek', 'DeepSeek 공식'), source('go', 'OpenCode Go')],
    set(id: unknown, enabled: unknown) {
      if ((id !== 'go' && id !== 'deepseek') || typeof enabled !== 'boolean') throw Error('잘못된 요청')
      saveJson(file, { ...prefs, [id]: enabled })
      prefs[id] = enabled
    },
  }
}
