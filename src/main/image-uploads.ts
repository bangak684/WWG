import { randomUUID } from 'node:crypto'
import { MAX_IMAGE_BYTES, IMAGE_LIMIT } from '../shared/attachments'
import { signature } from './pictures'

type Upload = { data: Buffer; mediaType: string; timer: ReturnType<typeof setTimeout> }

// 큰 첨부를 한 IPC 메시지에 합치지 않는다. 현재 앱 창만 보낸 이미지의 일회용 번호를 쓴다.
export class ImageUploads {
  private pending = new Map<string, Upload>()
  private bytes = 0
  constructor(private ttl = 180_000) {}

  stage(bytes: unknown) {
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error('이미지를 읽을 수 없습니다.')
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('이미지는 한 장에 ' + IMAGE_LIMIT + '까지 첨부할 수 있습니다.')
    if (this.pending.size >= 24 || this.bytes + bytes.byteLength > 6 * MAX_IMAGE_BYTES)
      throw new Error('다른 첨부를 전송 중입니다. 잠시 뒤 다시 보내세요.')
    const data = bytes.byteLength === bytes.buffer.byteLength ? Buffer.from(bytes.buffer) : Buffer.from(bytes)
    const mediaType = signature(data)
    if (!mediaType) throw new Error('PNG, JPEG, GIF, WebP 이미지만 붙일 수 있습니다.')
    const id = randomUUID()
    const timer = setTimeout(() => this.discard([id]), this.ttl)
    timer.unref()
    this.pending.set(id, { data, mediaType, timer })
    this.bytes += data.length
    return id
  }

  take(ids: string[]) {
    if (new Set(ids).size !== ids.length) throw new Error('첨부 이미지가 중복되었습니다.')
    const items = ids.map(id => {
      const item = this.pending.get(id)
      if (!item) throw new Error('첨부 이미지 준비 시간이 지났습니다. 다시 보내세요.')
      return { mediaType: item.mediaType, data: item.data }
    })
    this.discard(ids)
    return items
  }

  discard(ids: string[]) {
    for (const id of ids) {
      const item = this.pending.get(id)
      if (!item) continue
      clearTimeout(item.timer)
      this.pending.delete(id)
      this.bytes -= item.data.length
    }
  }
}
