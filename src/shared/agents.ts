export type AgentInput = { id?: string; name: string; command: string; args: string[] }
export type AgentSettings = AgentInput & { id: string; preset: boolean; installed: boolean; enabled: boolean; login?: string }

export function codexRunner(command: string, args: string[]) {
  const executable = command.split('/').at(-1)
  return /^(?:npx|npm|npx-cli\.js|npm-cli\.js|pnpm|bunx|bun|yarn)$/.test(executable ?? '') &&
    args.some(arg => /^(?:(?:--package|-p)=)?(?:@(?:agentclientprotocol|zed-industries)\/)?codex-acp(?:@[^/]+)?$/.test(arg))
}

// 직접 추가한 어댑터와 실행기 경로를 지정한 항목도 같은 기록 분리 정책을 쓴다.
export function isCodexCli({ id, command, args }: Pick<AgentInput, 'id' | 'command' | 'args'>) {
  const executable = command.split('/').at(-1)
  return id === 'codex' || executable === 'codex-acp' || executable === 'codex' || codexRunner(command, args)
}

// 공백이나 따옴표가 있는 인자도 실행할 때의 경계가 보이게 한다.
export function commandText({ command, args }: Pick<AgentInput, 'command' | 'args'>): string {
  return [command, ...args].map((part) => /^[a-zA-Z0-9_./:@%+=,-]+$/.test(part) ? part : "'" + part.replaceAll("'", "'\\''") + "'").join(' ')
}
