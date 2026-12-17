import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { validOrganization, validRuntimeKey, validTunnelId } from '../shared/tunnel'
import type { Vault } from './providers'

// 목록에는 마지막 터널과 조직 ID만 노출한다. 복호화한 ID가 일치해야 저장된 키를 사용할 수 있다.
export class TunnelKey {
  private record?: { id: string; organization?: string; encrypted: string }
  constructor(private path: string, private vault: Vault) {
    try {
      const data = JSON.parse(readFileSync(path, 'utf8'))
      if (typeof data.id === 'string' && validTunnelId(data.id) && typeof data.encrypted === 'string') {
        const organization = typeof data.organization === 'string' && validOrganization(data.organization) ? data.organization : undefined
        this.record = { id: data.id, organization, encrypted: data.encrypted }
      }
    } catch { /* 저장 전이거나 손상된 경우 새로 입력한다. */ }
  }
  get id() { return this.record?.id }
  get organization() { return this.record?.organization }
  async read(id: string) {
    const record = this.record
    if (!record || id !== record.id) throw new Error('이 터널에 저장된 키가 없습니다.')
    try {
      if (!await this.vault.available(true)) throw new Error()
      const data = JSON.parse(await this.vault.decrypt(Buffer.from(record.encrypted, 'base64')))
      if (record !== this.record || data.id !== id || data.organization !== record.organization || typeof data.apiKey !== 'string' || !validRuntimeKey(data.apiKey)) throw new Error()
      return data.apiKey as string
    } catch { throw new Error('저장된 키를 열지 못했습니다. 키체인을 확인하거나 새 키를 입력하세요.') }
  }
  async prepare(id: string, apiKey: string, organization?: string) {
    try {
      if ((organization !== undefined && !validOrganization(organization)) || !validTunnelId(id) || !validRuntimeKey(apiKey) || !await this.vault.available(true)) throw new Error()
      const encrypted = (await this.vault.encrypt(JSON.stringify({ id, apiKey, organization }))).toString('base64')
      if (!encrypted) throw new Error()
      const record = { id, encrypted, organization }
      // 시작 자체가 실패하면 이전에 저장한 키를 교체하지 않는다.
      return () => {
        const tmp = this.path + '.' + randomUUID()
        try {
          writeFileSync(tmp, JSON.stringify(record), { mode: 0o600, flag: 'wx' })
          renameSync(tmp, this.path)
          this.record = record
        } catch {
          try { unlinkSync(tmp) } catch {}
          throw new Error('터널을 시작했지만 키를 저장하지 못했습니다. 다음 연결 때 다시 입력하세요.')
        }
      }
    } catch { throw new Error('키체인으로 암호화하지 못했습니다. 키체인을 확인하거나 키 기억을 해제하세요.') }
  }
  forget() {
    try { unlinkSync(this.path) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('저장된 키를 삭제하지 못했습니다.')
    }
    this.record = undefined
  }
}
