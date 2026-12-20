type Sample = { at: number; tokens: number }
export function recentRate(samples: Sample[], at: number, minWindow = 450) {
  const end = samples.at(-1)
  const start = samples.find(s => at - s.at <= 3000)
  if (!start || !end || at - end.at > 1400 || end.at - start.at < minWindow || end.tokens <= start.tokens) return null
  return Math.round((end.tokens - start.tokens) * 10000 / (end.at - start.at)) / 10
}

// 조각이 도착한 시각으로 잰다. 대기나 도구 실행 뒤 첫 조각을 긴 구간의 속도로 환산하지 않는다.
export function outputSpeed(minWindow = 450) {
  let samples: Sample[] = []
  let trend: number[] = []
  let duration = 0
  let delta = 0
  const observe = (tokens: number, at: number) => {
    const prev = samples.at(-1)
    if (prev && (at <= prev.at || tokens === prev.tokens)) return null
    if (!prev || at - prev.at > 1400 || tokens < prev.tokens) {
      samples = []
      trend = []
    } else {
      delta += tokens - prev.tokens
      duration += at - prev.at
    }
    samples = samples.filter(s => at - s.at <= 3000)
    samples.push({ at, tokens })
    const rate = recentRate(samples, at, minWindow)
    if (rate !== null) trend = [...trend.slice(-15), rate]
    return { rate, trend, average: duration < minWindow ? null : Math.round(delta * 10000 / duration) / 10 }
  }
  observe.pause = () => { samples = []; trend = [] }
  return observe
}
