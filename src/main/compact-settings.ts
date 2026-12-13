import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEFAULT_COMPACT, isCompactSettings, type CompactSettings } from '../shared/compaction'

// 파일 내용: {"maxTokens": 100000, "idleMinutes": 60}. 없거나 틀리면 기본값
export function loadCompact(file: string): CompactSettings {
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return isCompactSettings(v) ? { maxTokens: v.maxTokens, idleMinutes: v.idleMinutes } : DEFAULT_COMPACT
  } catch {
    return DEFAULT_COMPACT
  }
}

export function saveCompact(file: string, settings: CompactSettings): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, JSON.stringify(settings, null, 2))
  renameSync(`${file}.tmp`, file)
}
