import type { Repeat } from './types'

export const MIN_INTERVAL_MINUTES = 5
export const MAX_INTERVAL_MINUTES = 7 * 24 * 60
export const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/

// after보다 뒤의 가장 가까운 실행 시각. 한 번 실행이 이미 지났으면 null. 시각은 이 Mac의 지역 시간이다
export function nextRunAfter(repeat: Repeat, after: number): number | null {
  switch (repeat.kind) {
    case 'once':
      return repeat.at > after ? repeat.at : null
    case 'interval':
      return after + repeat.minutes * 60_000
    case 'daily': {
      const [h, m] = repeat.time.split(':').map(Number)
      const d = new Date(after)
      d.setHours(h, m, 0, 0)
      if (d.getTime() <= after) d.setDate(d.getDate() + 1) // 서머타임이 있어도 다음 날 같은 시각이다
      return d.getTime()
    }
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

export function formatWhen(ms: number): string {
  const d = new Date(ms)
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function describeRepeat(repeat: Repeat): string {
  switch (repeat.kind) {
    case 'once':
      return `한 번 ${formatWhen(repeat.at)}`
    case 'daily':
      return `매일 ${repeat.time}`
    case 'interval':
      return repeat.minutes % 60 === 0 ? `${repeat.minutes / 60}시간마다` : `${repeat.minutes}분마다`
  }
}
