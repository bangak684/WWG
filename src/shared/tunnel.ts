export const TUNNEL_KEY_LIMIT = 8192

export function validTunnelId(id: string) {
  return /^tunnel_[a-z0-9]{32}$/.test(id)
}

// 터널 클라이언트의 키 접두사는 가정하지 않는다. 앞뒤 공백은 붙여넣을 때 제거한다.
export function validRuntimeKey(key: string) {
  return key.length > 0 && key.length <= TUNNEL_KEY_LIMIT && !/[\s\p{Cc}\p{Cf}]/u.test(key)
}

export function validOrganization(id: string) {
  return /^org[-_][A-Za-z0-9_-]{1,190}$/.test(id)
}
