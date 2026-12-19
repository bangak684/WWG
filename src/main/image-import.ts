import { lookup } from 'node:dns'
import type { IncomingMessage } from 'node:http'
import { get } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { WWG_VERSION } from '../shared/version'
import { isSafeExternalUrl } from '../shared/links'
import { MAX_IMAGE_BYTES } from '../shared/attachments'
import type { ImageImport, ImageIssue } from '../shared/image-import'
import { importBytes } from './image-format'
import { limitedReads } from './thumbnail'

const pending = limitedReads(2)
const privateV4 = new BlockList()
for (const [ip, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) privateV4.addSubnet(ip, prefix)
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
const reservedV6 = new BlockList()
for (const [ip, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const)
  reservedV6.addSubnet(ip, prefix, 'ipv6')

export function publicImageAddress(ip: string) {
  if (isIP(ip) === 4) return !privateV4.check(ip)
  return isIP(ip) === 6 && globalV6.check(ip, 'ipv6') && !reservedV6.check(ip, 'ipv6')
}
export function imageUrl(value: string) {
  if (value.length > 8192 || !isSafeExternalUrl(value)) return null
  const url = new URL(value)
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (url.protocol !== 'https:' || url.port || (isIP(host) ? !publicImageAddress(host) :
    !host.includes('.') || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/i.test(host))) return null
  url.hash = ''
  return url
}

class ImageError extends Error {
  constructor(readonly issue: ImageIssue) { super(issue) }
}

// 실제 소켓이 사용하는 주소를 검증한다. 리디렉션도 매번 같은 검사를 거치고 쿠키나 인증 헤더는 보내지 않는다.
function requestImage(url: URL, signal: AbortSignal) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = get(url, {
      signal, agent: false,
      headers: {
        Accept: 'image/webp,image/png,image/jpeg,image/gif,image/avif;q=0.8',
        'Accept-Encoding': 'identity', 'User-Agent': 'WWG/' + WWG_VERSION,
      },
      lookup(host, options, done) {
        lookup(host, { all: true }, (error, addresses) => {
          if (error) return done(error, '', 0)
          const safe = addresses.filter(a => publicImageAddress(a.address))
          if (!safe.length) return done(new ImageError('imageAddress'), '', 0)
          if (options.all) done(null, safe)
          else done(null, safe[0].address, safe[0].family)
        })
      },
    }, resolve)
    req.on('error', reject)
  })
}

export async function downloadImage(value: string, request = requestImage, signal = AbortSignal.timeout(20_000)): Promise<ImageImport> {
  try {
    let url = imageUrl(value)
    for (let redirects = 0; redirects <= 4 && url; redirects++) {
      const res = await request(url, signal)
      try {
        const status = res.statusCode ?? 0
        if ([301, 302, 303, 307, 308].includes(status)) {
          if (!res.headers.location) return { problem: 'imageAddress' }
          try { url = imageUrl(new URL(res.headers.location, url).href) }
          catch { return { problem: 'imageAddress' } }
          continue
        }
        if (status === 401 || status === 403) return { problem: 'imageDenied' }
        if (status === 404 || status === 410) return { problem: 'imageGone' }
        if (status !== 200) return { problem: 'imageServer' }
        if (Number(res.headers['content-length']) > MAX_IMAGE_BYTES) return { problem: 'imageLarge' }
        if (/^(?:text\/html|application\/xhtml\+xml)\b/i.test(res.headers['content-type'] ?? '')) return { problem: 'imagePage' }
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of res) {
          size += chunk.length
          if (size > MAX_IMAGE_BYTES) return { problem: 'imageLarge' }
          chunks.push(chunk)
        }
        return await importBytes(Buffer.concat(chunks, size))
      } finally { res.destroy() }
    }
    return { problem: 'imageAddress' }
  } catch (err) {
    return { problem: err instanceof ImageError ? err.issue : signal.aborted ? 'imageTimeout' : 'imageNetwork' }
  }
}

export function importImage(input: string | Uint8Array) {
  return pending(() => typeof input === 'string' ? downloadImage(input) : importBytes(Buffer.from(input.buffer, input.byteOffset, input.byteLength), true))
}
