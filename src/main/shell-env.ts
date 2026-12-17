import { execFile } from 'node:child_process'

export const ENV_MARK = '__WWG_ENV__'

// 셸 시작 파일이 찍는 인사말을 피하려고 표식 사이만 읽는다
export function parseEnv(out: string): Record<string, string> | null {
  const start = out.indexOf(ENV_MARK)
  const end = out.lastIndexOf(ENV_MARK)
  if (start < 0 || end <= start) return null
  const env: Record<string, string> = {}
  for (const pair of out.slice(start + ENV_MARK.length, end).split('\0')) {
    const eq = pair.indexOf('=')
    if (eq > 0) env[pair.slice(0, eq)] = pair.slice(eq + 1)
  }
  return env
}

// Finder에서 띄운 앱은 터미널의 PATH를 물려받지 못한다. 로그인 셸에 한 번 물어본다.
export function loginShellEnv(): Promise<Record<string, string>> {
  const fallback = () => Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined))
  return new Promise((resolve) => {
    const script = `printf %s ${ENV_MARK}; env -0; printf %s ${ENV_MARK}`
    execFile(process.env.SHELL ?? '/bin/zsh', ['-ilc', script], { timeout: 5000 }, (err, stdout) => resolve((err ? null : parseEnv(stdout)) ?? fallback()))
  })
}
