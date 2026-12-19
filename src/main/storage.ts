import { join } from 'node:path'
import { DraftStore } from './draft-store'
import type { Vault } from './providers'
import { TURN_BUDGET, TurnStore } from './turns'
import type { StorageState } from '../shared/storage'

export function personalStorage(dir: string, vault: Vault, confirm: (message: string, yes: string) => Promise<boolean>) {
  const drafts = new DraftStore(join(dir, 'records', 'drafts'), vault, join(dir, 'drafts'))
  const turns = new TurnStore(join(dir, 'records', 'turn-history'), vault, join(dir, 'turn-history'))
  let busy = false
  async function state(): Promise<StorageState> {
    return { drafts: await drafts.files.state(), turns: await turns.files.state() }
  }
  async function change(group: unknown, action: unknown) {
    if ((group !== 'drafts' && group !== 'turns') || (action !== 'import' && typeof action !== 'boolean')) throw Error('잘못된 요청')
    if (busy) throw Error('다른 기록을 처리하고 있습니다.')
    busy = true
    try {
      const files = group === 'drafts' ? drafts.files : turns.files
      const name = group === 'drafts' ? '초안과 전송 대기 글' : '파일 복원 지점과 대화 보조 기록'
      const current = await files.state()
      if (action === 'import') {
        if (!current.legacy) return
        const mode = current.encrypted ? '암호화해서' : '암호화 없이'
        if (!await confirm('이전 ' + name + '을 키체인으로 열어 ' + mode + ' 저장합니다. 새 사본을 확인한 뒤 옮긴 원본만 지웁니다. 중복되거나 읽을 수 없는 원본은 남겨 둡니다.', '기록 옮기기')) return
        await drafts.drain()
        return await files.importLegacy(group === 'turns' ? TURN_BUDGET : Infinity)
      }
      if (current.encrypted === action && !current.incomplete) return
      if (!action && !await confirm(name + '의 암호화를 끕니다. 기존 기록과 앞으로 저장할 기록을 같은 Mac 계정의 프로그램이 읽을 수 있습니다.', '암호화 끄기')) return
      await files.setEncrypted(action)
      if (group === 'turns') await turns.trim()
    } finally { busy = false }
  }
  return { drafts, turns, state, change, get busy() { return busy } }
}
