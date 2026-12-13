import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

// 파일 내용: {"dirs": ["/절대/경로", ...]}
export function loadWorkspaces(file: string): string[] {
  try {
    const dirs = (JSON.parse(readFileSync(file, 'utf8')) as { dirs?: unknown }).dirs
    return Array.isArray(dirs) ? dirs.filter((d) => typeof d === 'string') : []
  } catch {
    return []
  }
}

export function saveWorkspaces(file: string, dirs: string[]): void {
  mkdirSync(dirname(file), { recursive: true })
  // 쓰다가 죽어도 기존 목록이 깨지지 않게 임시 파일에 쓰고 바꿔치기한다
  writeFileSync(`${file}.tmp`, JSON.stringify({ dirs }, null, 2))
  renameSync(`${file}.tmp`, file)
}

export function addWorkspace(dirs: string[], dir: string): string[] {
  return dirs.includes(dir) ? dirs : [...dirs, dir]
}

export function removeWorkspace(dirs: string[], dir: string): string[] {
  return dirs.filter((d) => d !== dir)
}
