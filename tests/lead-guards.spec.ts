import { describe, expect, it, vi } from 'vitest'
import { installLeadGuards } from '../src/lead-guards.ts'
import { LEAD_PRESET } from '../src/workers/catalog.ts'

function setup() {
  const create = vi.fn(async (request: any) => request)
  const select = vi.fn(async (_agent: { id: string }, preset: string) => preset)
  const fork = vi.fn(async (request: any) => request)
  const controller = { create, fork }
  const presets = { select, defaultId: 'standard' }
  const services = {
    workspaceRegistry: { get: () => ({ id: 'space', sessionIds: ['lead'] }), archivedSessionIds: [] as string[] },
    remoteAccess: { allows: vi.fn((_target: { kind: string }) => true) },
    sessionQuery: { observeSession: async (id: string) => ({
      projections: { values: { agentPreset: id === 'old' ? LEAD_PRESET : 'worker' } },
      [Symbol.dispose]() {},
    }) },
  }
  const guards = installLeadGuards({
    sessionController: controller, agentPresets: presets, get: (key: keyof typeof services) => services[key],
  } as any, () => 'lead', (id, cwd) => id === 'maintenance' && cwd === '/maintenance')
  return { controller, presets, create, select, fork, ...guards, ...services }
}

describe('司南唯一入口', () => {
  const request = { workspaceId: 'space', agentPreset: LEAD_PRESET }

  it('只有入口可以初始化，原生冷恢复须命中可访问的绑定且不重复创建', async () => {
    const { controller, create, createLead, remoteAccess, workspaceRegistry } = setup()
    await expect(controller.create(request)).rejects.toThrow('司南')
    await expect(controller.create({ ...request, sessionId: 'other' })).rejects.toThrow('司南')
    const resume = { ...request, sessionId: 'lead' }
    expect(await controller.create(resume)).toEqual({ sessionId: 'lead', agentPreset: LEAD_PRESET })
    remoteAccess.allows.mockImplementationOnce(({ kind }) => kind !== 'workspace')
    await expect(controller.create(resume)).rejects.toThrow('司南')
    remoteAccess.allows.mockReturnValueOnce(true).mockReturnValueOnce(false)
    await expect(controller.create(resume)).rejects.toThrow('司南')
    workspaceRegistry.archivedSessionIds.push('lead')
    await expect(controller.create(resume)).rejects.toThrow('司南')
    expect(create).not.toHaveBeenCalled()
    await createLead(request)
    expect(create).toHaveBeenCalledExactlyOnceWith(request)
  })

  it('新会话不占用空白司南，兼容旧默认值，保留普通会话的复用', async () => {
    const { controller, presets, create } = setup()
    presets.defaultId = LEAD_PRESET
    const reuse = { workspaceId: 'a', sessionId: 'lead' }
    await controller.create(reuse)
    expect(create).toHaveBeenCalledWith({ workspaceId: 'a', agentPreset: 'standard' })
    expect(reuse.sessionId).toBe('lead')
    const normal = { workspaceId: 'a', sessionId: 'other', agentPreset: 'worker' }
    await controller.create(normal)
    expect(create.mock.calls[1][0]).toBe(normal)
  })

  it('维护会话仅在目标和工作目录都匹配时可创建', async () => {
    const { controller, create } = setup()
    const job = { agentPreset: LEAD_PRESET, sessionId: 'maintenance', cwd: '/maintenance' }
    await expect(controller.create({ ...job, cwd: '/' })).rejects.toThrow('司南')
    await controller.create(job)
    expect(create).toHaveBeenCalledExactlyOnceWith(job)
  })

  it('禁止手动切入切出和分叉司南，普通会话保留原生行为，卸载还原', async () => {
    const { controller, presets, create, fork, select, dispose } = setup()
    await expect(presets.select({ id: 'lead' }, 'standard')).rejects.toThrow('司南')
    await expect(presets.select({ id: 'other' }, LEAD_PRESET)).rejects.toThrow('司南')
    await presets.select({ id: 'other' }, 'worker')
    expect(select).toHaveBeenCalledOnce()
    for (const sessionId of ['lead', 'old']) await expect(controller.fork({ sessionId })).rejects.toThrow('分叉')
    await controller.fork({ sessionId: 'child' })
    expect(fork).toHaveBeenCalledExactlyOnceWith({ sessionId: 'child' })
    dispose()
    expect(controller.create).toBe(create)
    expect(controller.fork).toBe(fork)
    expect(presets.select).toBe(select)
  })
})
