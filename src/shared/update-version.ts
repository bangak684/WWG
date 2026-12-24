// 앱과 macOS 배포 도구에서 같은 버전 규칙을 사용한다.
// 채널 도입 전에 공개했던 0.0.1~0.0.6은 기존 정규판으로만 읽는다.
export function updateVersion(value: unknown) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return
  const [major, minor, patch] = value.split('.').map(Number)
  if (![major, minor, patch].every(Number.isSafeInteger)) return
  if (major === 0 && minor === 0 && patch === 0) return
  if (major === 0 && minor > 0 && patch > 0) return
  const legacy = major === 0 && minor === 0 && patch <= 6
  return { value, major, minor, patch, legacy, test: major === 0 && minor === 0 && !legacy }
}

export type UpdateVersion = NonNullable<ReturnType<typeof updateVersion>>

// 채널마다 번호가 독립적이다. 서로 다른 채널의 최신 여부는 숫자로 비교하지 않는다.
export function compareVersions(a: UpdateVersion, b: UpdateVersion) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch
}

export function canPatch(from: UpdateVersion, to: UpdateVersion) {
  if (from.test !== to.test) return false
  const { major, minor, patch } = from
  if (to.major !== major) return to.major === major + 1 && to.minor === 0 && to.patch === 0
  if (to.minor !== minor) return to.minor === minor + 1 && to.patch === 0
  return to.patch === patch + 1
}
