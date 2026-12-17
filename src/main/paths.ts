import { join } from 'node:path'

// 패키징된 앱에서는 SDK가 asar 안의 실행 파일을 가리키는데, asar 안의 파일은 실행할 수 없다.
// electron-builder.yml의 asarUnpack으로 밖에 풀어 둔 것을 대신 넘긴다.
export function packagedClaudePath(resourcesPath: string): string {
  return join(resourcesPath, 'app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude')
}
