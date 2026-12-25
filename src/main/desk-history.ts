import { readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { DESKTOP, STAGES, STATUSES, WORKERS, ended, teamReceipt, type Job, type TeamReceipt } from '../shared/desk'
import { teamOutput } from '../shared/team-activity'
import { loadJson, saveJson } from './json-file'

export type DeskData = { jobs: Job[]; events: { id: string; task_id: string; kind: string; text: string }[] }
type History = { version: 1; order: number; jobs: Job[] }
const uuid = /^[a-f0-9-]{36}$/
const row = (j: Job) => typeof j?.id === 'string' && uuid.test(j.id) &&
  Array.isArray(j.files) && Array.isArray(j.artifacts) && Array.isArray(j.updates)

// 저장 도중 손상된 팀 하나가 다른 대화의 작업판과 목록까지 깨뜨리지 않도록 한다.
// 과거 기록은 화면에 표시만 한다. 읽어들인 지시를 다시 실행하지 않는다.
const board = z.object({
  parallel:z.number().int().positive(), notice:z.string().optional(), inspect:z.boolean().optional(),
  tasks:z.array(z.object({
    id:z.number().int().positive(), kind:z.string().refine(v => Object.hasOwn(WORKERS,v)),
    title:z.string(), task:z.string(), scope:z.array(z.string()), after:z.array(z.number().int()),
    writes:z.array(z.string()).optional(), conflicts:z.array(z.number().int()).optional(),
  })),
})
const stage = z.string().refine(v => Object.hasOwn(STAGES,v))
const verdict = z.enum(['pass','fix','blocked']).optional()
const storedJob = z.object({
  dir:z.string(), agent:z.string().regex(/^[a-z0-9-]+$/), worktree:z.boolean(),
  sessionId:z.string().optional(), role:z.string().optional(), roleName:z.string().optional(),
  created:z.number(), updated:z.number(), status:z.string().refine(v => Object.hasOwn(STATUSES,v)),
  answer:z.string(), error:z.string(), prompt:z.string().optional(), model:z.string(), usedModel:z.string().optional(),
  updates:z.array(z.object({ text:z.string() })),
  team:z.object({ stage, round:z.number(), decisionId:z.string().regex(/^[a-f0-9]{16}$/), board, outcome:verdict }).optional(),
  step:z.object({ stage, round:z.number(), verdict, meter:z.object({
    output:z.number().nonnegative().optional(), rate:z.number().nonnegative().optional(),
  }).optional() }).optional(),
})

// 기존 tasks.json과 이벤트는 계속 같은 파일에서 읽고 쓴다.
// 새 자동 협업만 팀별로 함께 저장해, 상태가 바뀔 때 다른 팀의 원문을 다시 쓰지 않는다.
export class DeskHistory {
  private main: string
  private dir: string
  private order = 0
  private groups = new Map<string, number>()

  constructor(root: string) {
    this.main = join(root,'tasks.json')
    this.dir = join(root,'teams')
  }

  load(): DeskData {
    const data = loadJson<DeskData>(this.main, (v): v is DeskData => {
      const d = v as DeskData
      return Array.isArray(d?.events) && Array.isArray(d?.jobs) && d.jobs.every(row)
    }, { jobs:[], events:[] })
    this.groups.clear()
    const seen = new Set(data.jobs.map(j => j.id))
    const history: History[] = []
    let names
    try { names = readdirSync(this.dir,{ withFileTypes:true }) }
    catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') console.warn('WWG: 협업 작업 목록을 열 수 없습니다.')
      return data
    }
    for (const entry of names) {
      if (!entry.isFile() || !/^[a-f0-9-]{36}\.json$/.test(entry.name)) continue
      const id = entry.name.slice(0,-5)
      const team = loadJson<History | null>(join(this.dir,entry.name),(v): v is History => {
        const h = v as History
        if (h?.version !== 1 || !Number.isSafeInteger(h.order) || !Array.isArray(h.jobs) || !h.jobs.length) return false
        const root = h.jobs[0]
        if (root?.id !== id || !root.team?.decisionId || typeof root.prompt !== 'string' || !Number.isFinite(root.created)) return false
        return h.jobs.every((j,i) => row(j) && j.group === id && j.source === 'app' && !seen.has(j.id) &&
          (i ? j.step && !j.team : !j.step) && j.dir === root.dir && j.worktree === root.worktree && storedJob.safeParse(j).success) && new Set(h.jobs.map(j => j.id)).size === h.jobs.length
      },null)
      if (!team) continue
      this.groups.set(id,team.order)
      this.order = Math.max(this.order,team.order)
      for (const j of team.jobs) {
        seen.add(j.id)
        if (j.prompt === undefined) j.prompt = team.jobs[0].prompt
      }
      history.push(team)
    }
    if (!history.length) return data
    // 담당자 완료 시각에 관계없이 팀은 시작 시각 순으로 붙여 표시한다.
    history.sort((a,b) => b.jobs[0].created - a.jobs[0].created || b.order - a.order)
    const jobs: Job[] = []
    let next = 0
    for (const job of data.jobs) {
      if (!job.step) while (history[next]?.jobs[0].created >= job.created) jobs.push(...history[next++].jobs)
      jobs.push(job)
    }
    while (next < history.length) jobs.push(...history[next++].jobs)
    return { ...data,jobs }
  }

  save(data: DeskData, changed?: Job, insert = false) {
    const group = changed?.group
    if (!group || (!this.groups.has(group) && !(insert && changed?.team?.decisionId))) {
      const jobs = this.groups.size ? data.jobs.filter(j => !this.groups.has(j.group)) : data.jobs
      saveJson(this.main,{ ...data,jobs })
      return
    }
    if (!uuid.test(group)) throw new Error('협업 기록 번호를 확인하세요.')
    const path = join(this.dir,group + '.json')
    const jobs = data.jobs.filter(j => j.group === group)
    if (!jobs.length) {
      try { unlinkSync(path) }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err }
      this.groups.delete(group)
      return
    }
    const order = this.groups.get(group) ?? ++this.order
    // 여러 역할에 공통인 목표는 한 번만 보관한다. 실행 중 화면 키는 재시작 시 달라진다.
    const rows = jobs.map((j,i) => ({ ...j, key:undefined, prompt:i && j.prompt === jobs[0].prompt ? undefined : j.prompt }))
    saveJson(path,{ version:1,order,jobs:rows },true)
    this.groups.set(group,order)
  }
}

// 목록 제한이 묶음 중간에 걸려도 결과를 함께 복사할 수 있게 한다.
export function recentJobs(visible: Job[], limit = 100) {
  const recent = new Set(visible.slice(0,limit).map(j => j.group))
  for (const j of visible) if (!ended(j.status)) recent.add(j.group)
  const jobs: Job[] = []
  const earlier: TeamReceipt[] = []
  const members = new Map<string, Job[]>()
  for (const j of visible) {
    if (j.thread || j.agent === DESKTOP || recent.has(j.group)) jobs.push(j)
    else if (j.team) {
      const receipt = teamReceipt(j)
      if (receipt) earlier.push(receipt)
    } else if (j.step && j.role) {
      const group = members.get(j.group)
      if (group) group.push(j)
      else members.set(j.group,[j])
    }
  }
  // 요약 카드에 필요한 합계만 보낸다. 과거 대화 전문을 모두 화면에 복사하지 않는다.
  for (const receipt of earlier) {
    const steps = members.get(receipt.id)
    if (steps) {
      const output = teamOutput(steps)
      if (output) receipt.output = output
    }
  }
  return earlier.length ? { jobs, earlier } : { jobs }
}
