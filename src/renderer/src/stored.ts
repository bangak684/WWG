import { useCallback, useState } from 'react'

// 화면 배치처럼 이 Mac의 이 앱에만 두면 되는 작은 설정. 없거나 모양이 다르면 기본값을 쓴다
function load<T>(key: string, fallback: T): T {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    return v !== null && typeof v === typeof fallback && Array.isArray(v) === Array.isArray(fallback) ? (v as T) : fallback
  } catch {
    return fallback
  }
}

export function useStored<T>(key: string, fallback: T): [T, (next: T | ((old: T) => T)) => void] {
  const [value, setValue] = useState(() => load(key, fallback))
  const set = useCallback((next: T | ((old: T) => T)) => {
    setValue((old) => {
      const v = typeof next === 'function' ? (next as (old: T) => T)(old) : next
      localStorage.setItem(key, JSON.stringify(v))
      return v
    })
  }, [key])
  return [value, set]
}
