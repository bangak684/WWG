import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { execFileSync } from 'node:child_process'

// 릴리스 전용 태그는 stable의 자식일 수 있어 두 이력의 공통 커밋을 기준으로 삼는다.
function gitBase() {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim()
  const source = process.env.WWG_SOURCE_REVISION
  if (source) {
    if (!/^[a-f0-9]{40}$/.test(source) || git('rev-parse', 'HEAD') !== source) throw Error('Git 빌드 커밋이 다릅니다.')
    return { base: source, source: true }
  }
  try { return { base: git('merge-base', 'HEAD', 'origin/stable'), source: false } }
  catch { return { base: '', source: false } }
}

export default defineConfig({
  main: { define: { __WWG_GIT__: JSON.stringify(gitBase()) } },
  preload: {
    // 샌드박스 렌더러의 preload는 ESM을 쓸 수 없어서 CommonJS로 낸다
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: { plugins: [react()] },
})
