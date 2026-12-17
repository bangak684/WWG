export type AgentInput = { id?: string; name: string; command: string; args: string[] }
export type AgentSettings = AgentInput & { id: string; preset: boolean; installed: boolean; enabled: boolean; login?: string }

// 공백이나 따옴표가 있는 인자도 실행할 때의 경계가 보이게 한다.
export function commandText({ command, args }: Pick<AgentInput, 'command' | 'args'>): string {
  return [command, ...args].map((part) => /^[a-zA-Z0-9_./:@%+=,-]+$/.test(part) ? part : "'" + part.replaceAll("'", "'\\''") + "'").join(' ')
}
