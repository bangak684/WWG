import { dirname } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { dialog, type BrowserWindow } from 'electron'
import { z } from 'zod'
import { DESKTOP, DOT, FILE_LIMIT, ended, type DeskSnapshot } from '../shared/desk'
import { RATIOS } from '../shared/image-generation'
import { ImageUploads } from './image-uploads'
import { MAX_IMAGE_BYTES } from '../shared/attachments'
import { validOrganization, validRuntimeKey, validTunnelId } from '../shared/tunnel'
import type { DesktopLink } from './desktop-link'
import { Desk, jobRows, roleList } from './desk'
import { readPicture } from './pictures'
import type { TunnelKey } from './tunnel-key'
import { DotBridge } from './dot-bridge'

const id = z.string().uuid()
const organization = z.string().trim().refine((s) => !s || validOrganization(s)).optional()
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('list') }),
  z.strictObject({ type: z.literal('generateImage'), prompt: z.string().trim().min(1).max(32000), ratio: z.enum(RATIOS), thread: id.optional(),
    reference: z.union([
      z.strictObject({ job: id, file: id }),
      z.strictObject({ name: z.string().min(1).max(255), bytes: z.instanceof(Uint8Array).refine((v) => v.byteLength <= MAX_IMAGE_BYTES) }),
    ]).optional() }),
  z.object({ type: z.literal('roles'), roles: roleList }),
  z.object({ type: z.literal('desktop'), operation: z.enum(['check', 'connect', 'stop', 'remove']) }),
  z.object({ type: z.literal('bridge'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('tunnel'), id: z.string().trim().max(200), apiKey: z.string().trim().refine(validRuntimeKey).optional(), remember: z.boolean().optional(), organization }),
  z.strictObject({ type: z.literal('tunnelSaved'), organization, id: z.string().refine(validTunnelId) }),
  z.strictObject({ type: z.literal('tunnelForget'), id: z.string().refine(validTunnelId) }),
  z.object({ type: z.literal('chat'), agent: z.enum([DOT, DESKTOP]), thread: id.optional(), text: z.string(), files: z.array(id).max(6),
    uploads: z.array(z.union([
      z.strictObject({ name: z.string().min(1).max(220), bytes: z.instanceof(Uint8Array).refine((v) => v.byteLength <= FILE_LIMIT) }),
      z.strictObject({ name: z.string().min(1).max(220), token: id }),
    ])).max(6).optional() }),
  z.object({ type: z.literal('submit'), dir: z.string(), rows: jobRows }),
  z.object({ type: z.literal('extra'), id, text: z.string() }),
  z.object({ type: z.literal('answer'), id, text: z.string() }),
  z.object({ type: z.literal('cancel'), id }),
  z.object({ type: z.literal('remove'), id }),
  z.object({ type: z.literal('save'), id, file: id }),
])
export function registerDesk(
  handle: (channel: string, fn: (...args: unknown[]) => unknown) => void,
  desk: Desk, bridge: DotBridge, desktop: DesktopLink, window: () => BrowserWindow | null, keys?: TunnelKey, uploads = new ImageUploads(),
) {
  function snapshot(): DeskSnapshot {
    // 목록 제한이 묶음 중간에 걸려도 결과를 함께 복사할 수 있게 한다.
    const recent = new Set(desk.jobs.slice(0, 100).map((job) => job.group))
    for (const j of desk.jobs) if (!ended(j.status)) recent.add(j.group)
    const jobs = desk.jobs.filter((j) => j.thread || j.agent === DOT || j.agent === DESKTOP || recent.has(j.group))
    return { roles: desk.roles, desktop: desktop.snapshot(), jobs, active: desk.active, bridge: { ...bridge.snapshot(), savedTunnel: keys?.id, savedOrganization: keys?.organization } }
  }
  const pick = async (key: boolean) => {
    const win = window()
    if (!win) throw new Error('창을 먼저 열어 주세요.')
    const result = await dialog.showOpenDialog(win, {
      title: key ? 'WWG 전용 터널의 런타임 API 키 파일 선택' : '이 작업에 보낼 파일 선택',
      properties: key ? ['openFile'] : ['openFile', 'multiSelections'],
    })
    return result.canceled ? [] : result.filePaths
  }
  handle('wwg:deskPicture', async (jobId, fileId) => {
    if (typeof jobId !== 'string' || typeof fileId !== 'string') throw new Error('잘못된 요청')
    const file = desk.get(jobId).artifacts.find((f) => f.id === fileId)
    if (!file) throw new Error('파일이 없습니다.')
    const path = desk.files.path(jobId, file)
    const result = await readPicture(dirname(path), path)
    if ('problem' in result) throw new Error('그림을 불러올 수 없습니다.')
    return result.data
  })
  handle('wwg:deskFiles', async () => desk.files.pick(await pick(false)))
  handle('wwg:desk', async (input) => {
    const args = action.safeParse(input)
    if (!args.success) throw new Error('잘못된 요청')
    const a = args.data
    switch (a.type) {
      case 'list': break
      case 'roles': desk.saveRoles(a.roles); break
      case 'desktop': await desktop.change(a.operation); break
      case 'bridge':
        if (a.enabled) await bridge.enable()
        else bridge.stop()
        break
      case 'tunnelSaved': {
        if (!keys) throw new Error('저장된 키가 없습니다.')
        const apiKey = await keys.read(a.id)
        const org = (a.organization ?? keys.organization) || undefined
        const save = org !== keys.organization ? await keys.prepare(a.id, apiKey, org) : undefined
        await bridge.connect(a.id, { apiKey, organization: org })
        save?.()
        break
      }
      case 'tunnelForget':
        if (!keys || keys.id !== a.id) throw new Error('저장된 터널을 확인하세요.')
        keys.forget()
        break
      case 'tunnel': {
        if (!validTunnelId(a.id)) throw new Error('터널 관리에서 복사한 전체 터널 ID를 입력하세요.')
        if (a.remember && (!a.apiKey || !keys)) throw new Error('키를 기억하려면 직접 입력하세요.')
        if (a.apiKey !== undefined) {
          const save = a.remember ? await keys!.prepare(a.id, a.apiKey, a.organization || undefined) : undefined
          await bridge.connect(a.id, { apiKey: a.apiKey, organization: a.organization || undefined })
          save?.()
        } else {
          const [file] = await pick(true)
          if (file) await bridge.connect(a.id, { file, organization: a.organization || undefined })
        }
        break
      }
      case 'generateImage': desk.generate(a); break
      case 'chat': {
        if (a.agent === DESKTOP ? !desktop.snapshot().enabled : !bridge.snapshot().url) throw new Error('먼저 연결을 켜세요.')
        const pending = uploads.take((a.uploads ?? []).flatMap(item => 'token' in item ? [item.token] : []))
        let index = 0
        const files = a.uploads?.map(item => 'token' in item ? { name: item.name, bytes: pending[index++].data } : item)
        desk.chat(a.agent, a.thread, a.text, a.files, files)
        break
      }
      case 'submit':
        if (a.rows.some((r) => r.agent === DESKTOP) && !desktop.snapshot().enabled) throw new Error('ChatGPT 앱 연결을 먼저 켜세요.')
        if (a.rows.some((r) => r.agent === DOT) && !bridge.snapshot().url) throw new Error('Dot 연결을 먼저 켜세요.')
        desk.dispatch(a.dir, a.rows)
        break
      case 'extra':
      case 'answer': await desk.control(a.id, a.type, a.text); break
      case 'cancel': await desk.control(a.id, 'cancel'); break
      case 'remove': desk.remove(a.id); break
      case 'save': {
        const win = window()
        const file = desk.get(a.id).artifacts.find((f) => f.id === a.file)
        if (!win || !file) throw new Error('파일이 없습니다.')
        const dest = await dialog.showSaveDialog(win, { title: '결과 파일 저장', defaultPath: file.name })
        if (!dest.canceled && dest.filePath) await writeFile(dest.filePath, desk.files.bytes(a.id, file), { mode: 0o600 })
        break
      }
    }
    return snapshot()
  })
}
