// 앱과 macOS 배포 도구에서 같은 버전 규칙을 사용한다.
// 0.0.1~0.0.6은 옛 정규판, 이후 0.0.x는 이전 규칙으로 설치된 테스트판이다.
export function updateVersion(value: unknown) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return
  const [major, minor, patch] = value.split('.').map(Number)
  if (![major, minor, patch].every(Number.isSafeInteger)) return
  if (major === 0 && minor === 0 && patch === 0) return
  const legacy = major === 0 && minor === 0 && patch <= 6
  return { value, major, minor, patch, legacy, test: major === 0 && patch > 0 && !legacy }
}

export type UpdateVersion = NonNullable<ReturnType<typeof updateVersion>>

export function compareVersions(a: UpdateVersion, b: UpdateVersion) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch
}

// 현재 정규판의 테스트만 허용한다. 이전 계열이나 다음 정규판의 테스트는 섞지 않는다.
export function testFor(stable: UpdateVersion, candidate: UpdateVersion) {
  return stable.major === 0 && stable.minor > 0 && stable.patch === 0 &&
    candidate.test && candidate.minor === stable.minor
}

export function canPatch(from: UpdateVersion, to: UpdateVersion) {
  if (to.test && !from.test) return testFor(from, to) && to.patch === 1
  if (from.test && !to.test && from.minor === 0) return false
  const { major, minor, patch } = from
  if (to.major !== major) return to.major === major + 1 && to.minor === 0 && to.patch === 0
  if (to.minor !== minor) return to.minor === minor + 1 && to.patch === 0
  return to.patch === patch + 1
}
