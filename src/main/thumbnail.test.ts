import { expect, test } from 'vitest'
import sharp from 'sharp'
import { limitedReads, thumbnail } from './thumbnail'

const photo = (width: number, height: number) => sharp({ create: { width, height, channels: 4 as const, background: '#525b7733' } })

test('대화용 미리보기는 긴 변을 제한하고 비율, 투명도, 실제 해상도를 보존한다', async () => {
  const large = await photo(2380, 1190).png().toBuffer()
  const preview = await thumbnail(large)
  expect(preview).toMatchObject({ originalSize: { width: 2380, height: 1190 } })
  if (!('data' in preview)) throw Error('그림이 없습니다.')
  const small = Buffer.from(preview.data.split(',')[1], 'base64')
  expect(await sharp(small).metadata()).toMatchObject({ width: 960, height: 480, hasAlpha: true, format: 'webp' })
  expect(await sharp(large).metadata()).toMatchObject({ width: 2380, height: 1190, format: 'png' })
})

test('작은 이미지는 변환하지 않고 큰 세로 사진은 회전 방향을 반영한다', async () => {
  const png = await photo(80, 30).png().toBuffer()
  expect(await thumbnail(png)).toEqual({ data: 'data:image/png;base64,' + png.toString('base64') })
  const portrait = await photo(1200, 600).jpeg().withMetadata({ orientation: 6 }).toBuffer()
  const preview = await thumbnail(portrait)
  expect(preview).toMatchObject({ originalSize: { width: 600, height: 1200 } })
  if (!('data' in preview)) throw Error('그림이 없습니다.')
  expect(await sharp(Buffer.from(preview.data.split(',')[1], 'base64')).metadata()).toMatchObject({ width: 360, height: 720 })
})

test('수십 MB의 원본을 그대로 전송하지 않고 잘못된 데이터는 거절한다', async () => {
  const huge = Buffer.alloc(50 * 1024 * 1024)
  const png = await photo(32, 32).png().toBuffer()
  png.copy(huge)
  const reply = await thumbnail(huge)
  if (!('data' in reply)) throw Error('축소 실패')
  expect(reply.originalSize).toEqual({ width: 32, height: 32 })
  expect(reply.data.length).toBeLessThan(2048)
  expect(await thumbnail(Buffer.from('invalid'))).toEqual({ problem: 'format' })
})

test('동시 미리보기 원본은 두 장으로 제한하고 오류 뒤에도 남은 요청을 처리한다', async () => {
  const queue = limitedReads(2)
  let open = 0, max = 0
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => queue(async () => {
    max = Math.max(max, ++open)
    await new Promise((resolve) => setTimeout(resolve, 2))
    open--
    if (i === 0) throw Error('파일이 없습니다.')
    return i
  })))
  expect(max).toBe(2)
  expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(9)
})
