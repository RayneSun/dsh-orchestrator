import type { Context } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WeeklyMaintenance } from '../src/weekly-maintenance.ts'
import { legacyDaydreamPreset } from '../src/memory/names.ts'
import { LEAD_PRESET } from '../src/workers/catalog.ts'

const profiles: string[] = []
const daydreamSessionId = 'session-daydream'

type Target = { kind: 'new' | 'new_once'; create: { cwd?: string; agentPreset: string }; sessionId?: string }
  | { kind: 'session'; sessionId: string }

afterEach(async () => {
  for (const path of profiles.splice(0)) await rm(path, { recursive: true, force: true })
})

async function fixture() {
  const profile = await mkdtemp(join(tmpdir(), 'orchestrator-daydream-'))
  profiles.push(profile)
  const tasks = new Map<string, {
    id: string; title: string; prompt: string; target: Target; status: string; updatedAt: string
    lastDelivery?: { targetSessionId: string }
  }>()
  const sessions = new Map<string, { header: { cwd: string; agentPreset: string } }>()
  const reserve = (target: Target): Target => target.kind === 'new_once' ? { ...target, sessionId: daydreamSessionId } : target
  let revision = 0
  let enabled = true
  const schedule = {
    catalog: async () => [...tasks.values()],
    create: vi.fn(async (request: { title: string; prompt: string; target: Target }) => {
      const task = { ...request, target: reserve(request.target), id: 'daydream-id', status: 'active', updatedAt: String(++revision) }
      tasks.set(task.id, task)
      return task
    }),
    edit: vi.fn(async ({ id, expectedUpdatedAt, patch }: {
      id: string; expectedUpdatedAt: string; patch: { active?: boolean; prompt?: string; target?: Target }
    }) => {
      const task = tasks.get(id)
      if (!task) return { code: 'schedule_not_found' }
      if (task.updatedAt !== expectedUpdatedAt) return { code: 'schedule_conflict' }
      if (patch.active !== undefined) task.status = patch.active ? 'active' : 'paused'
      if (patch.prompt !== undefined) task.prompt = patch.prompt
      if (patch.target !== undefined) task.target = reserve(patch.target)
      task.updatedAt = String(++revision)
      return task
    }),
  }
  const warn = vi.fn()
  const host = {
    logger: { warn },
    sessionPersistence: { stat: async (id: string) => sessions.get(id) },
    inject: (_services: unknown, handler: (ctx: unknown) => void) => handler({
      get: () => schedule,
      effect: (setup: () => unknown) => setup(),
    }),
  } as unknown as Context
  const start = async () => {
    const daydream = new WeeklyMaintenance(host, profile, 'daydream', () => enabled)
    daydream.start()
    await daydream.refresh()
    expect(warn).not.toHaveBeenCalled()
    return daydream
  }
  const directory = join(profile, 'data', 'dsh-orchestrator', 'daydream')
  const save = async (receipt: object) => {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'registration.json'), JSON.stringify(receipt))
  }
  return { host, profile, start, tasks, sessions, schedule, directory, save, setEnabled: (next: boolean) => { enabled = next } }
}

it('断舍离独立登记每周任务，重启复用同一个预约会话', async () => {
  const f = await fixture()
  for (let i = 0; i < 2; i++) {
    const job = new WeeklyMaintenance(f.host, f.profile, 'declutter')
    job.start()
    await job.refresh()
    expect(await job.admits('daydream-id', daydreamSessionId)).toBe(true)
    expect(job.workspace).toBe(join(f.profile, 'data', 'dsh-orchestrator', 'declutter', 'workspace'))
  }
  expect(f.schedule.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    title: '断舍离', prompt: expect.stringContaining('orchestrator_archive'),
    timing: { kind: 'cron', cron: { expression: '0 14 * * 5', time_zone: expect.any(String) } },
    target: expect.objectContaining({ kind: 'new_once' }),
  }))
})

describe('白日梦原生任务', () => {
  it('只登记一次，并保留用户删除的决定', async () => {
    const f = await fixture()
    const daydream = await f.start()
    expect(f.schedule.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: '白日梦',
      timing: { kind: 'cron', cron: { expression: '0 14 * * 5', time_zone: expect.any(String) } },
      target: { kind: 'new_once', create: { cwd: daydream.workspace, agentPreset: LEAD_PRESET } },
    }))
    expect(await daydream.admits('daydream-id', daydreamSessionId)).toBe(true)
    expect(await daydream.admits('daydream-id', 'another-session')).toBe(false)
    expect(await daydream.admits('other-job', daydreamSessionId)).toBe(false)
    const task = f.tasks.get('daydream-id')!
    task.target = { kind: 'session', sessionId: daydreamSessionId }
    f.sessions.set(daydreamSessionId, { header: { cwd: daydream.workspace, agentPreset: LEAD_PRESET } })
    const restarted = await f.start()
    expect(await restarted.admits(task.id, daydreamSessionId)).toBe(true)
    expect(f.schedule.edit).not.toHaveBeenCalled()
    expect(f.schedule.create).toHaveBeenCalledTimes(1)
    f.tasks.delete('daydream-id')
    expect(await daydream.admits('daydream-id', daydreamSessionId)).toBe(false)
    await f.start()
    expect(f.schedule.create).toHaveBeenCalledTimes(1)
  })

  it('只恢复因关闭记忆而暂停的任务，保留用户暂停或修改', async () => {
    const f = await fixture()
    const daydream = await f.start()
    const task = f.tasks.get('daydream-id')!
    task.title = '用户自定义名称'
    task.prompt += '\n用户补充说明。'
    f.setEnabled(false)
    await daydream.refresh()
    expect(task.status).toBe('paused')
    expect(await daydream.admits(task.id, daydreamSessionId)).toBe(false)
    f.setEnabled(true)
    await f.start()
    expect(task.status).toBe('active')
    expect(task.title).toBe('用户自定义名称')
    expect(task.prompt).toContain('用户补充说明。')

    await f.schedule.edit({ id: task.id, expectedUpdatedAt: task.updatedAt, patch: { active: false } })
    f.setEnabled(false)
    await daydream.refresh()
    f.setEnabled(true)
    await daydream.refresh()
    expect(task.status).toBe('paused')
  })

  it('原地迁移旧任务，保留用户提示词及记忆开关管理的暂停', async () => {
    const f = await fixture()
    const oldPrompt = '<!-- dsh-orchestrator:daydream -->\n旧说明'
    await f.save({ id: 'old', revision: createHash('sha256').update(oldPrompt).digest('hex'), pausedAt: 'original' })
    const task = {
      id: 'old', title: '自定义白日梦', prompt: `${oldPrompt}\n用户的补充说明`, status: 'paused',
      target: { kind: 'new', create: { cwd: join(f.directory, 'workspace'), agentPreset: legacyDaydreamPreset } } as Target,
      updatedAt: 'original',
    }
    f.tasks.set(task.id, task)
    f.setEnabled(false)
    const daydream = await f.start()
    expect(task.target).toEqual({ kind: 'new_once', create: { cwd: daydream.workspace, agentPreset: LEAD_PRESET }, sessionId: daydreamSessionId })
    expect(task.status).toBe('paused')
    expect(task.prompt).toContain('用户的补充说明')
    expect(task.title).toBe('自定义白日梦')
    expect(f.schedule.create).not.toHaveBeenCalled()
    f.setEnabled(true)
    await f.start()
    expect(task.status).toBe('active')
    expect(task.target).toMatchObject({ sessionId: daydreamSessionId })
  })

  it('凭原生投递回执和会话头恢复未保存的会话绑定', async () => {
    const f = await fixture()
    await f.save({ id: 'old' })
    f.tasks.set('old', { id: 'old', title: '白日梦', prompt: '已迁移', status: 'active', updatedAt: 'original',
      target: { kind: 'session', sessionId: daydreamSessionId }, lastDelivery: { targetSessionId: daydreamSessionId } })
    const withoutHeader = await f.start()
    expect(await withoutHeader.admits('old', daydreamSessionId)).toBe(false)
    f.sessions.set(daydreamSessionId, { header: { cwd: join(f.directory, 'workspace'), agentPreset: LEAD_PRESET } })
    const recovered = await f.start()
    expect(await recovered.admits('old', daydreamSessionId)).toBe(true)
    expect(f.schedule.edit).not.toHaveBeenCalled()
  })

  it('已有旧预设会话时，原任务一次切换至主控会话并继续复用', async () => {
    const f = await fixture()
    const cwd = join(f.directory, 'workspace')
    const previousSession = 'session-old-daydream'
    await f.save({ id: 'old', sessionId: previousSession })
    f.sessions.set(previousSession, { header: { cwd, agentPreset: legacyDaydreamPreset } })
    const task = { id: 'old', title: '白日梦', prompt: '用户维护指令', status: 'active', updatedAt: 'original',
      target: { kind: 'session', sessionId: previousSession } as Target, lastDelivery: { targetSessionId: previousSession } }
    f.tasks.set(task.id, task)

    const daydream = await f.start()
    expect(task.target).toEqual({ kind: 'new_once', create: { cwd, agentPreset: LEAD_PRESET }, sessionId: daydreamSessionId })
    expect(task.lastDelivery.targetSessionId).toBe(previousSession)
    expect(task.prompt).toBe('用户维护指令')
    expect(await daydream.admits(task.id, previousSession)).toBe(false)
    expect(await daydream.admits(task.id, daydreamSessionId)).toBe(true)
    await f.start()
    expect(f.schedule.edit).toHaveBeenCalledTimes(1)
  })

  it('未开启记忆时不登记，也不改变其他插件的任务', async () => {
    const f = await fixture()
    f.tasks.set('ciri', { id: 'ciri', title: '白日梦', prompt: '<!-- dsh-ciri:daydream -->', status: 'active',
      target: { kind: 'new', create: { agentPreset: 'ciri' } }, updatedAt: 'original' })
    f.setEnabled(false)
    const daydream = await f.start()
    expect(f.schedule.create).not.toHaveBeenCalled()
    f.setEnabled(true)
    await daydream.refresh()
    f.setEnabled(false)
    await daydream.refresh()
    expect(f.tasks.get('ciri')?.status).toBe('active')
  })
})
