import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { readPrompt } from '../messages.ts'
import { LEAD_PRESET } from '../workers/catalog.ts'
import { legacyDaydreamPreset } from './names.ts'

const title = '白日梦'
const tag = '<!-- dsh-orchestrator:daydream -->'
const prompt = `${tag}\n${readPrompt('daydream')}`
const promptRevision = (text: string) => createHash('sha256').update(text).digest('hex')
const revision = promptRevision(prompt)

type CreationTarget = { kind: 'new_once'; create: { cwd: string; agentPreset: string } }
type StoredTarget =
  | { kind: 'new'; create: { cwd?: string; agentPreset?: string } }
  | { kind: 'new_once'; sessionId: string; create: { cwd?: string; agentPreset?: string } }
  | { kind: 'session'; sessionId: string }
type SchedulePatch = { prompt?: string; active?: boolean; target?: CreationTarget }

const isDaydreamPreset = (preset: string | undefined) => preset === LEAD_PRESET || preset === legacyDaydreamPreset

interface DaydreamTask {
  id: string
  prompt: string
  status: string
  updatedAt?: string
  target: StoredTarget
  lastDelivery?: { targetSessionId: string }
}

interface DaydreamSchedule {
  catalog(): Promise<DaydreamTask[]>
  create(request: {
    title: string
    prompt: string
    timing: { kind: 'cron'; cron: { expression: string; time_zone: string } }
    target: CreationTarget
  }): Promise<DaydreamTask>
  edit(request: {
    id: string
    action: 'update'
    expectedUpdatedAt: string | null
    patch: SchedulePatch
  }): Promise<DaydreamTask | { code: string }>
}

interface Registration {
  id: string
  sessionId?: string
  revision?: string
  /** Revision of the pause we made for the memory switch. */
  pausedAt?: string
}

async function readRegistration(path: string): Promise<Registration | undefined> {
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (text === undefined) return
  const record = JSON.parse(text) as Partial<Registration> | null
  if (!record?.id || typeof record.id !== 'string' ||
    (record.sessionId !== undefined && (typeof record.sessionId !== 'string' || !record.sessionId)) ||
    (record.revision !== undefined && typeof record.revision !== 'string') ||
    (record.pausedAt !== undefined && typeof record.pausedAt !== 'string')) throw new Error('白日梦登记记录无效')
  return record as Registration
}

async function saveRegistration(directory: string, path: string, registration: Registration) {
  const stage = await mkdtemp(join(directory, '.registration-'))
  try {
    const file = join(stage, 'daydream.json')
    await writeFile(file, JSON.stringify(registration), { mode: 0o600 })
    await rename(file, path)
  } finally { await rm(stage, { recursive: true, force: true }) }
}

export class Daydream {
  private readonly directory: string
  readonly workspace: string
  private readonly receipt: string
  private schedule?: DaydreamSchedule
  private registration?: Registration
  private pending = Promise.resolve()

  constructor(private readonly host: Context, profileDir: string, private readonly enabled: () => boolean) {
    this.directory = join(profileDir, 'data', 'dsh-orchestrator', 'daydream')
    this.workspace = join(this.directory, 'workspace')
    this.receipt = join(this.directory, 'registration.json')
  }

  start() {
    this.host.inject(['schedule', 'sessionController'], ctx => {
      const schedule = ctx.get('schedule') as DaydreamSchedule
      ctx.effect(() => {
        this.schedule = schedule
        void this.refresh()
        return () => { if (this.schedule === schedule) this.schedule = undefined }
      }, 'orchestrator: daydream schedule')
    })
  }

  refresh(): Promise<void> {
    this.pending = this.pending.then(async () => {
      const schedule = this.schedule
      if (schedule) await this.reconcile(schedule)
    }).catch(error => this.host.logger.warn(`Orchestrator: 白日梦登记失败：${String(error)}`))
    return this.pending
  }

  async admits(scheduleId: string, sessionId: string): Promise<boolean> {
    await this.pending
    const { schedule, registration } = this
    if (!this.enabled() || registration?.id !== scheduleId || registration.sessionId !== sessionId || !schedule) return false
    const task = (await schedule.catalog()).find(entry => entry.id === scheduleId)
    return this.enabled() && !!task && task.target.kind !== 'new' && task.target.sessionId === sessionId
      && (task.target.kind === 'session' || task.target.create.cwd === this.workspace && task.target.create.agentPreset === LEAD_PRESET)
  }

  private async targetPreset({ target, lastDelivery }: DaydreamTask, known?: Registration): Promise<string | undefined> {
    if (target.kind !== 'session') {
      return target.create.cwd === this.workspace ? target.create.agentPreset : undefined
    }
    // A delivery can commit before we save the native reservation in our own receipt.
    if (known?.sessionId !== target.sessionId && lastDelivery?.targetSessionId !== target.sessionId) return
    const stored = await this.host.sessionPersistence.stat(target.sessionId as SessionId)
    return stored?.header.cwd === this.workspace ? stored.header.agentPreset : undefined
  }

  private async reconcile(schedule: DaydreamSchedule, retryConflict = true): Promise<void> {
    const known = await readRegistration(this.receipt)
    this.registration = known
    const enabled = this.enabled()
    if (!known && !enabled) return
    const candidates: DaydreamTask[] = []
    for (const task of await schedule.catalog()) {
      if (known ? task.id === known.id : task.prompt.startsWith(tag) && isDaydreamPreset(await this.targetPreset(task))) candidates.push(task)
    }
    if (candidates.length > 1) throw new Error('发现多个白日梦任务，请在自动化任务中核对')
    const [task] = candidates
    const target: CreationTarget = { kind: 'new_once', create: { cwd: this.workspace, agentPreset: LEAD_PRESET } }
    if (!task) {
      if (known || !this.enabled()) return
      await mkdir(this.workspace, { recursive: true, mode: 0o700 })
      if (!this.enabled()) return
      const created = await schedule.create({
        title, prompt,
        timing: { kind: 'cron', cron: { expression: '0 14 * * 5', time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } },
        target,
      })
      if (created.target.kind !== 'new_once') throw new Error('白日梦未获得原生会话预约')
      await this.record({ id: created.id, revision, sessionId: created.target.sessionId })
      return
    }
    const preset = await this.targetPreset(task, known)
    if (!isDaydreamPreset(preset)) return

    const patch: SchedulePatch = {}
    if (task.target.kind === 'new' || preset === legacyDaydreamPreset) patch.target = target
    if (known?.revision && known.revision !== revision && promptRevision(task.prompt) === known.revision) patch.prompt = prompt
    let pausedAt = task.status === 'paused' && known?.pausedAt === task.updatedAt ? known?.pausedAt : undefined
    if (!enabled && task.status === 'active') patch.active = false
    if (enabled && pausedAt) patch.active = true
    if (enabled) await mkdir(this.workspace, { recursive: true, mode: 0o700 })

    let destination = task.target
    if (Object.keys(patch).length) {
      const updated = await schedule.edit({ id: task.id, action: 'update', expectedUpdatedAt: task.updatedAt ?? null, patch })
      if ('code' in updated) {
        if (updated.code === 'schedule_conflict' && retryConflict) return this.reconcile(schedule, false)
        if (updated.code === 'schedule_not_found' || updated.code === 'schedule_conflict') return
        throw new Error(updated.code)
      }
      pausedAt = patch.active === false || pausedAt && patch.active === undefined ? updated.updatedAt : undefined
      destination = updated.target
    }
    if (destination.kind === 'new') throw new Error('白日梦未获得原生会话预约')
    const { sessionId } = destination
    if (known?.revision !== revision || known.sessionId !== sessionId || known.pausedAt !== pausedAt) {
      await this.record({ id: task.id, revision, sessionId, ...(pausedAt && { pausedAt }) })
    }
  }

  private async record(registration: Registration) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await saveRegistration(this.directory, this.receipt, registration)
    this.registration = registration
  }
}
