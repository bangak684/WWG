import type { Vault } from './providers'

// Electron이 실제 암호화 키를 관리한다. WWG는 초기화 결과와 진행 중인 요청만 공유한다.
// 거절한 뒤에는 글자마다 다시 묻지 않고 사용자가 저장/연결을 재시도할 때만 다시 확인한다.
export function sharedVault(storage: Vault): Vault {
  let check: Promise<boolean> | undefined
  let denied = false
  function available(retry = false) {
    if (retry && denied) { denied = false; check = undefined }
    check ??= Promise.resolve().then(() => storage.available()).catch(() => false).then((ok) => {
      denied = !ok
      return ok
    })
    return check
  }
  async function requireAccess() {
    if (!await available()) throw new Error('키체인 접근 권한을 확인하세요.')
  }
  return {
    available,
    async encrypt(text) { await requireAccess(); return storage.encrypt(text) },
    async decrypt(data) { await requireAccess(); return storage.decrypt(data) },
  }
}
