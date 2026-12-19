import type { IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'
import sharp from 'sharp'
import { expect, test, vi } from 'vitest'
import { MAX_IMAGE_BYTES } from '../shared/attachments'
import { downloadImage, imageUrl, publicImageAddress } from './image-import'
import { importBytes } from './image-format'

const url = 'https://example.com/path/item?id=3'
const photo = () => sharp({ create: { width: 96, height: 48, channels: 4, background: '#83a2cc' } })
function response(statusCode: number, headers: Record<string, string> = {}, chunks: Buffer[] = []): IncomingMessage {
  return Object.assign(Readable.from(chunks), { statusCode, headers }) as unknown as IncomingMessage
}

test('공개 HTTPS 주소만 허용하고 로컬·사설 IP 및 다른 프로토콜을 거절한다', () => {
  expect(imageUrl(url)?.href).toBe(url)
  expect(imageUrl('https://example.com/original#token')?.hash).toBe('')
  for (const bad of ['http://example.com/a.jpg', 'file:///tmp/a.jpg', 'https://foo:bar@example.com/',
    'https://127.0.0.1', 'https://0x7f000001/', 'https://[::1]', 'https://[::ffff:127.0.0.1]',
    'https://host.local', 'https://localhost.', 'https://intranet/', 'https://10.0.0.3', 'https://169.254.169.254',
    'https://example.com:9001/a.png', 'https://user@example.com/', 'https://example.com/a\nb']) expect(imageUrl(bad)).toBeNull()
  for (const addr of ['0.0.0.0', '172.20.0.1', '192.168.1.1', '100.64.0.1', 'ff00::1', 'fc00::1', 'fe80::a', '::ffff:10.0.0.1', 'not-ip'])
    expect(publicImageAddress(addr)).toBe(false)
  expect(publicImageAddress('1.1.1.1')).toBe(true)
  expect(publicImageAddress('2606:4700:4700::1111')).toBe(true)
})

test('상대 경로 리디렉션과 분할 응답을 처리하고 확장자와 다른 실제 형식을 확인한다', async () => {
  const png = await photo().png().toBuffer()
  const request = vi.fn(async (address: URL) => address.pathname === '/path/item' ?
    response(302, { location: '../content.jpg?size=1' }) :
    response(200, { 'content-type': 'application/octet-stream' }, [png.subarray(0, 10), png.subarray(10)]))
  expect(await downloadImage(url, request)).toEqual({ data: 'data:image/png;base64,' + png.toString('base64') })
  expect(request.mock.calls.map(([u]) => u.href)).toEqual([url, 'https://example.com/content.jpg?size=1'])
})

test('주소 이동마다 확인하고 횟수와 실제 내려받은 바이트를 제한한다', async () => {
  for (const location of ['http://img.example.com/file', 'https://[::1]/', '//192.168.1.1/', 'file:///tmp/x.png']) {
    const request = vi.fn(async () => response(302, { location }))
    expect(await downloadImage(url, request)).toEqual({ problem: 'imageAddress' })
    expect(request).toHaveBeenCalledTimes(1)
  }
  const loop = vi.fn(async () => response(307, { location: url }))
  expect(await downloadImage(url, loop)).toEqual({ problem: 'imageAddress' })
  expect(loop).toHaveBeenCalledTimes(5)
  const mb = Buffer.alloc(1024 * 1024)
  for (const r of [response(200, { 'content-length': String(MAX_IMAGE_BYTES + 1) }), response(200, {}, Array(51).fill(mb))]) {
    expect(await downloadImage(url, async () => r)).toEqual({ problem: 'imageLarge' })
    expect(r.destroyed).toBe(true)
  }
})

test('로그인 페이지·접근 거부·링크 만료·서버 오류·네트워크와 시간 초과를 구분한다', async () => {
  for (const [status, issue] of [[401, 'imageDenied'], [403, 'imageDenied'], [404, 'imageGone'], [410, 'imageGone'], [503, 'imageServer']] as const) {
    expect(await downloadImage(url, async () => response(status))).toEqual({ problem: issue })
  }
  expect(await downloadImage(url, async () => response(200, { 'content-type': 'text/html; charset=utf-8' }))).toEqual({ problem: 'imagePage' })
  const failed = async () => { throw Error('URL with private parameters') }
  expect(await downloadImage(url, failed)).toEqual({ problem: 'imageNetwork' })
  expect(await downloadImage(url, failed, AbortSignal.abort())).toEqual({ problem: 'imageTimeout' })
  expect(await importBytes(Buffer.from('<!doctype html><title>Sign in</title>'))).toEqual({ problem: 'imagePage' })
  expect(await importBytes(Buffer.from('<svg onload="alert(1)"/>'))).toEqual({ problem: 'imageFormat' })
  const png = await photo().png().toBuffer()
  expect(await importBytes(png.subarray(0, 65))).toEqual({ problem: 'imageFormat' })
})

test('AVIF와 TIFF 및 재시도한 파일은 원래 크기의 PNG 사본으로 복구한다', async () => {
  for (const input of [await photo().avif().toBuffer(), await photo().tiff().toBuffer(), await photo().webp().toBuffer()]) {
    const result = await importBytes(input, input.toString('latin1', 0, 4) === 'RIFF')
    if (!('data' in result)) throw new Error(result.problem)
    expect(result.data.startsWith('data:image/png;base64,')).toBe(true)
    expect(await sharp(Buffer.from(result.data.split(',')[1], 'base64')).metadata()).toMatchObject({ width: 96, height: 48 })
  }
})
