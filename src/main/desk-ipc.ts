import { dirname } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { dialog, type BrowserWindow } from 'electron'
import { z } from 'zod'
import { DESKTOP, FILE_LIMIT, type DeskSnapshot } from '../shared/desk'
import { RATIOS } from '../shared/image-generation'
import { recentJobs } from './desk-history'
import { ImageUploads } from './image-uploads'
import { MAX_IMAGE_BYTES } from '../shared/attachments'
import type { DesktopLink } from './desktop-link'
import { Desk, jobRows, roleList, teamRequest } from './desk'
import { readPicture } from './pictures'

const id = z.string().uuid()
const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('list') }),
  teamRequest,
  z.strictObject({ type: z.literal('generateImage'), prompt: z.string().trim().min(1).max(32000), ratio: z.enum(RATIOS), thread: id.optional(),
    reference: z.union([
      z.strictObject({ job: id, file: id }),
      z.strictObject({ name: z.string().min(1).max(255), bytes: z.instanceof(Uint8Array).refine((v) => v.byteLength <= MAX_IMAGE_BYTES) }),
    ]).optional() }),
  z.object({ type: z.literal('roles'), roles: roleList }),
  z.object({ type: z.literal('desktop'), operation: z.enum(['check', 'connect', 'stop', 'remove']) }),
  z.object({ type: z.literal('chat'), agent: z.literal(DESKTOP), thread: id.optional(), text: z.string(), files: z.array(id).max(6),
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
  desk: Desk, desktop: DesktopLink, window: () => BrowserWindow | null, uploads = new ImageUploads(),
) {
  function snapshot(): DeskSnapshot {
    return { roles:desk.roles, desktop:desktop.snapshot(), ...recentJobs(desk.jobs), active:desk.active }
  }
  const pick = async () => {
    const win = window()
    if (!win) throw new Error('창을 먼저 열어 주세요.')
    const result = await dialog.showOpenDialog(win, {
      title: '이 작업에 보낼 파일 선택',
      properties: ['openFile', 'multiSelections'],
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
  handle('wwg:deskFiles', async () => desk.files.pick(await pick()))
  handle('wwg:teamPlan', async (input) => desk.planTeam(input))
  handle('wwg:openTeamMember', async input => {
    const parsed = id.safeParse(input)
    if (!parsed.success) throw new Error('협업 작업 번호를 확인하세요.')
    return desk.openTeamMember(parsed.data)
  })
  handle('wwg:teamHistory', async (input) => {
    const parsed = id.safeParse(input)
    if (!parsed.success) throw new Error('협업 작업 번호를 확인하세요.')
    const root = desk.get(parsed.data)
    if (!root.team?.decisionId || root.source !== 'app') throw new Error('이 협업 기록을 열 수 없습니다.')
    return desk.jobs.filter(j => j.group === root.id)
  })
  handle('wwg:desk', async (input) => {
    const args = action.safeParse(input)
    if (!args.success) throw new Error('잘못된 요청')
    const a = args.data
    switch (a.type) {
      case 'list': break
      case 'roles': desk.saveRoles(a.roles); break
      case 'desktop': await desktop.change(a.operation); break
      case 'generateImage': desk.generate(a); break
      case 'chat': {
        if (!desktop.snapshot().enabled) throw new Error('먼저 연결을 켜세요.')
        const pending = uploads.take((a.uploads ?? []).flatMap(item => 'token' in item ? [item.token] : []))
        let index = 0
        const files = a.uploads?.map(item => 'token' in item ? { name: item.name, bytes: pending[index++].data } : item)
        desk.chat(a.agent, a.thread, a.text, a.files, files)
        break
      }
      case 'team': desk.collaborate(a); break
      case 'submit':
        if (a.rows.some((r) => r.agent === DESKTOP) && !desktop.snapshot().enabled) throw new Error('ChatGPT 앱 연결을 먼저 켜세요.')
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
