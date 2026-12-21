import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

// 작은 설정 파일 하나. 없거나 모양이 틀리면 기본값을 쓴다
export function loadJson<T>(file: string, isValid: (v: unknown) => v is T, fallback: T): T {
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return isValid(v) ? v : fallback
  } catch {
    return fallback
  }
}

// 쓰다가 죽어도 기존 파일이 깨지지 않게 임시 파일에 쓰고 바꿔치기한다
export function saveJson(file: string, value: unknown, compact = false): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, compact ? 0 : 2))
  renameSync(`${file}.tmp`, file)
}
