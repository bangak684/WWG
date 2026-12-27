import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

// 메모리에 남겨 둔 목록과 누적값을 다른 창에서 저장한 버전과 구별한다.
export function jsonRevision(file: string) {
  const stat = statSync(file, { throwIfNoEntry:false })
  if (!stat) return ''
  if (!stat.isFile()) throw new Error('저장된 파일을 확인할 수 없습니다.')
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
}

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
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  // 기존 임시 파일은 중단된 저장이나 다른 실행의 것일 수 있다. 링크를 따라가거나 덮어쓰지 않는다.
  const pending = file + '.tmp'
  const old = lstatSync(pending, { throwIfNoEntry: false })
  if (old && (!old.isFile() || old.nlink !== 1)) throw new Error('임시 저장 경로를 확인할 수 없습니다.')
  const tmp = old ? pending + '-' + randomUUID() : pending
  writeFileSync(tmp, JSON.stringify(value, null, compact ? 0 : 2), { flag: 'wx', mode: 0o600 })
  try { renameSync(tmp, file) }
  catch (error) {
    try { unlinkSync(tmp) } catch { /* 원래 저장 오류를 전달한다. */ }
    throw error
  }
}
