// 외부 dsh는 Electron의 app.asar를 읽을 수 없어 계측 플러그인과 사전을 독립 모듈로 묶는다.
import { build } from 'vite'

await build({
  configFile: false,
  build: {
    target: 'es2023',
    outDir: 'out/dsh-meter',
    lib: { entry: 'resources/dsh-meter/meter.mjs', formats: ['es'], fileName: () => 'meter.mjs' },
  },
})
