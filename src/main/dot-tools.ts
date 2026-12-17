import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { WWG_VERSION } from '../shared/version'
import { DESKTOP, DOT, FILE_LIMIT, type Job } from '../shared/desk'
import { type Desk, type Sender, jobRows } from './desk'

const task = { task_id: z.string().uuid() }
const model = { used_model: z.string().max(180).optional(), used_effort: z.string().max(32).optional() }
const words = z.string().trim().min(1).max(4000)
const file = { name: z.string().min(1).max(220), base64: z.string().max(4 * Math.ceil(FILE_LIMIT / 3)) }
const ok = { accepted: true }
function decode(data: string) {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4) throw new Error('base64 형식을 확인하세요.')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > FILE_LIMIT) throw new Error('파일은 8MB까지 가능합니다.')
  return bytes
}
function status(j: Job) {
  return { task_id: j.id, prompt: j.prompt, role: j.roleName, agent: j.agent, batch_id: j.group, status: j.status, updates: j.updates, answer: j.answer, error: j.error,
    used_model: j.usedModel, used_effort: j.usedEffort, artifacts: j.artifacts, updated: j.updated }
}

// 두 주소의 권한을 분리한다. 원격 수신자는 로컬 작업을 실행하거나 디스크 경로를 지정할 수 없다.
export type Endpoint = 'dot' | 'agent' | 'desktop'
export type Approve = (summary: string) => Promise<boolean>
const projectId = (dir: string) => createHash('sha256').update(dir).digest('hex').slice(0, 24)
export function deskServer(desk: Desk, role: Endpoint, signal: AbortSignal, approve?: Approve, sender?: Sender | null) {
  const desktop = role === 'desktop'
  const who = desktop ? DESKTOP : DOT
  const owned = (id: string) => {
    if (!desktop) {
      const job = desk.dot(id, true)
      if (job.owner !== sender?.owner) throw new Error('이 세션의 작업이 아닙니다.')
      return job
    }
    const j = desk.get(id)
    if (j.source !== 'desktop') throw new Error('이 연결의 작업이 아닙니다.')
    return j
  }
  async function allow(text: string) {
    if (!approve || !await approve(text) || signal.aborted) throw new Error('실행 요청이 취소되었습니다.')
  }
  const server = new McpServer({ name: desktop ? 'wwg-desktop' : role === 'dot' ? 'wwg-dot' : 'wwg-dispatch', version: WWG_VERSION })
  function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S,
    run: (args: z.infer<z.ZodObject<S>>) => unknown, readOnly = false) {
    const input = z.object(shape)
    server.registerTool(name, { description, inputSchema: input, annotations: { readOnlyHint: readOnly, openWorldHint: !readOnly, destructiveHint: name === 'cancel_task' || name === 'dispatch_tasks' || name === 'supplement_task' } },
      async (args: unknown) => {
        try {
          if (sender === null) throw new Error('메인 세션에서 Dot 위임을 선택하세요.')
          if (signal.aborted) throw new Error('연결 종료')
          return { content: [{ type: 'text' as const, text: JSON.stringify(await run(input.parse(args))) }] }
        } catch (err) {
          const error = err instanceof Error && !('code' in err) ? err.message : '파일을 처리할 수 없습니다.'
          return { isError: true, content: [{ type: 'text' as const, text: error }] }
        }
      })
  }
  function download(id: string, fileId: string, result: boolean) {
    const j = result ? owned(id) : desk.inbox(id, who)
    const item = (result ? j.artifacts : j.files).find((f) => f.id === fileId)
    if (!item || (!result && j.status !== 'running' && j.status !== 'waiting')) throw new Error('이 작업에서 읽을 수 없는 파일입니다.')
    return { ...item, base64: desk.files.bytes(id, item).toString('base64') }
  }
  if (role !== 'agent') {
    tool('get_current_user', 'Check the WWG connection without exposing local account details.', {}, () => ({ connected: true, name: 'WWG' }), true)
    tool('poll_tasks', 'Claim new tasks. Process control_events once each and acknowledge their ids in ack next time.', {
      wait_seconds: z.number().int().min(0).max(25).optional(), ack: z.array(z.string().uuid()).max(128).optional(),
    }, (x) => desk.poll(x.wait_seconds ?? 20, x.ack ?? [], signal, who))
    tool('report_progress', 'Confirm receipt promptly and report work at least every 10 minutes.', { ...task, ...model, progress: words },
      (x) => { desk.report(x.task_id, 'progress', x.progress, x.used_model, x.used_effort, who); return ok })
    tool('ask_followup', 'Pause this task for a user answer. Watch control_events via poll_tasks.', { ...task, question: words },
      (x) => { desk.report(x.task_id, 'question', x.question, undefined, undefined, who); return ok })
    tool('reply_to_app', 'Finish one running task with a final answer or an error.', { ...task, ...model, answer: z.string().trim().min(1).max(120000), failed: z.boolean().optional() },
      (x) => { desk.report(x.task_id, x.failed ? 'error' : 'reply', x.answer, x.used_model, x.used_effort, who); return ok })
    tool('download_attached_file', 'Read a file attached by the sender of this task.', { ...task, file_id: z.string().uuid() },
      (x) => download(x.task_id, x.file_id, false), true)
    tool('upload_artifact', 'Return a named result, base64 encoded, up to 8 MiB per file, 6 files per task.', { ...task, ...file },
      (x) => desk.upload(x.task_id, x.name, decode(x.base64), who))
  }
  if (role === 'dot') {
    tool('get_task', 'Check a claimed task and its current instructions, files and updates.', task, ({ task_id }) => {
      const j = desk.inbox(task_id, DOT)
      if (j.status === 'queued') throw new Error('poll_tasks로 먼저 작업을 받으세요.')
      return { ...status(j), role_instructions: j.roleInstructions, model: j.model || 'auto',
        reasoning_effort: j.effort || 'auto', environment: j.environment || 'auto', attached_files: j.files }
    }, true)
    tool('send_to_app', 'Post an update on a running task in WWG.', { ...task, message: words },
      (x) => { desk.report(x.task_id, 'progress', x.message); return ok })
    tool('cancel_request', 'Cancel a task already claimed by Dot.', { ...task, reason: words.optional() }, async (x) => {
      const job = desk.inbox(x.task_id, DOT)
      if (job.status !== 'running' && job.status !== 'waiting') throw new Error('수신한 작업만 취소할 수 있습니다.')
      await desk.control(job.id, 'cancel', x.reason)
      return ok
    })
  }
  if (desktop) {
    tool('list_targets', 'List WWG project IDs, enabled CLIs and saved subagent roles. Pick a role_id or agent per task.', {}, () => {
      const { folders, agents } = desk.targets()
      return { projects: folders.map((dir) => ({ project_id: projectId(dir), name: basename(dir) })), agents,
        roles: desk.roles.filter((r) => agents.includes(r.agent)).map(({ instructions, ...r }) => ({ ...r, role_id: r.id })) }
    }, true)
    tool('dispatch_tasks', 'Ask the owner in WWG before delegating. Use a saved role_id OR an enabled agent. WWG handles approval requests. Do not recursively dispatch.', {
      project_id: z.string().length(24),
      tasks: z.array(z.object({
        role_id: z.string().min(1).max(64).optional(), agent: z.string().min(1).optional(),
        prompt: z.string().trim().min(1).max(32000), model: z.string().optional(), reasoning_effort: z.string().optional(),
        worktree: z.boolean().optional(), attachments: z.array(z.object(file)).max(6).optional(),
      })).min(1).max(6),
    }, async ({ project_id, tasks }) => {
      const { folders, agents } = desk.targets()
      const dir = folders.find((d) => projectId(d) === project_id)
      if (!dir) throw new Error('등록한 프로젝트를 선택하세요.')
      const roles = desk.roles
      const rows = jobRows.parse(tasks.map((x) => {
        const r = roles.find((v) => v.id === x.role_id)
        const agent = r?.agent ?? x.agent
        if (x.role_id && (!r || x.agent || x.model || x.reasoning_effort) || !agent || !agents.includes(agent))
          throw new Error('저장한 역할 하나 또는 사용 가능한 CLI 하나를 선택하세요.')
        return { role: r?.id, agent, prompt: x.prompt, model: r?.model ?? x.model ?? '', effort: r?.effort ?? x.reasoning_effort ?? '',
          worktree: !!x.worktree, environment: '', files: [] }
      }))
      const summary = rows.map((r, i) => [
        (i + 1) + '. ' + [roles.find((p) => p.id === r.role)?.name, r.agent, r.model, r.effort,
          r.worktree ? '새 워크트리' : '현재 폴더'].filter(Boolean).join(' · '),
        r.prompt, ...(tasks[i].attachments ?? []).map((f) => '첨부 파일 ' + f.name),
      ].join('\n')).join('\n\n')
      await allow('ChatGPT 또는 Codex에서 요청한 작업을 실행할까요?\n결과와 결과 파일은 이 Mac의 연결된 클라이언트가 받을 수 있습니다.\n\n' + dir + '\n\n' + summary)
      if (desk.roles !== roles) throw new Error('역할 설정이 바뀌었습니다. 다시 요청하세요.')
      const jobs = desk.dispatch(dir, rows, 'desktop',
        tasks.map((t) => (t.attachments ?? []).map((f) => ({ name: f.name, data: decode(f.base64) }))))
      return { batch_id: jobs[0].group, task_ids: jobs.map((j) => j.id) }
    })
  } else if (role === 'agent') {
    tool('dispatch_tasks', 'Send up to six independent jobs to Dot. Only include content authorized for transfer.', {
      tasks: z.array(z.object({
        prompt: z.string().trim().min(1).max(32000), model: z.string().optional(), reasoning_effort: z.string().optional(),
        role_name: z.string().trim().min(1).max(48).optional(), environment: z.string().optional(), attachments: z.array(z.object(file)).max(6).optional(),
      })).min(1).max(6),
    }, ({ tasks }) => {
      const jobs = desk.dispatch('', tasks.map((x) => ({ prompt: x.prompt, model: x.model ?? '', effort: x.reasoning_effort ?? '',
        environment: x.environment ?? '', worktree: false, files: [], agent: DOT })), 'agent',
      tasks.map((x) => (x.attachments ?? []).map((f) => ({ name: f.name, data: decode(f.base64) }))), undefined, sender ?? undefined, tasks.map((x) => x.role_name))
      return { batch_id: jobs[0].group, task_ids: jobs.map((j) => j.id) }
    })
  }
  if (role !== 'dot') {
    const own = () => desk.jobs.filter((j) => desktop ? j.source === 'desktop' : j.source === 'agent' && j.agent === DOT && j.owner === sender?.owner)
    const wait = { wait_seconds: z.number().int().min(0).max(25).optional() }
    tool('get_task_status', 'Read task updates, answer and files. Optionally wait for a change.', { ...task, ...wait }, async (x) => {
      const job = owned(x.task_id)
      await desk.waitForJobs([job], x.wait_seconds ?? 0, signal)
      return status(job)
    }, true)
    tool('get_batch_status', 'Read the batch. Set wait_seconds to wait for progress, a question or completion.', { batch_id: z.string().uuid(), ...wait },
      async (x) => {
        const jobs = own().filter((j) => j.group === x.batch_id)
        await desk.waitForJobs(jobs, x.wait_seconds ?? 0, signal)
        return jobs.map(status)
      }, true)
    tool('read_push_messages', 'Read questions and updates after a Unix timestamp in milliseconds.', { after: z.number().optional() },
      (x) => own().filter((j) => j.updated > (x.after ?? 0)).slice(0, 20).map(status), true)
    tool('download_artifact', 'Read an artifact of a task sent by this connection.', { ...task, file_id: z.string().uuid() },
      (x) => download(x.task_id, x.file_id, true), true)
    for (const [name, kind] of [['answer_followup', 'answer'], ['supplement_task', 'extra'], ['cancel_task', 'cancel']] as const) {
      if (desktop && kind === 'answer') continue
      tool(name, kind === 'answer' ? 'Answer a question.' : kind === 'extra' ? 'Add a request.' : 'Cancel one task.',
        { ...task, text: words.optional() }, async (x) => {
          const j = owned(x.task_id)
          if (desktop) await allow([kind === 'cancel' ? '이 작업을 취소할까요?' : '이 작업에 추가 지시를 보낼까요?', j.dir, j.agent, j.prompt, x.text].join('\n\n'))
          await desk.control(x.task_id, kind, x.text)
          return ok
        })
    }
  }
  return server
}
