import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestratorService } from '../src/service.ts'
import { LEAD_PRESET } from '../src/workers/catalog.ts'

function harness() {
  const sessions = new Map<string, {agentPreset?: string; blank: boolean}>()
  const bindings = new Map<string, {sessionId: string}>()
  const conversations = new Map<string, {parentSessionId: string}>()
  const workspaceRegistry = {
    create: vi.fn(async (path: string) => ({ id: 'a', path, sessionIds: [...sessions.keys()] })),
    list: () => [{id: 'a', sessionIds: [...sessions.keys()]}, {id: 'b', sessionIds: []}],
    archivedSessionIds: [] as string[],
  }
  const sessionController = {
    list: vi.fn(async () => ({items: [...sessions].map(([sessionId, s], updatedAt) => ({
      sessionId, blank: s.blank, updatedAt,
    }))})),
    create: vi.fn(async ({sessionId = 'new', agentPreset}) => {
      sessions.set(sessionId, {agentPreset, blank: true})
      return {sessionId, agentPreset}
    }),
  }
  const services = {
    workspaceRegistry, remoteAccess: { allows: (_target: { kind: string }) => true },
    sessionQuery: {observeSession: async (id: string) => ({
      projections: {values: {agentPreset: sessions.get(id)?.agentPreset, sessionListMetadata: sessions.get(id)}},
      [Symbol.dispose]() {},
    })},
  }
  const service: OrchestratorService = Object.assign(Object.create(OrchestratorService.prototype), {
    ready: Promise.resolve(), chain: Promise.resolve(),
    hostCtx: {sessionController, emit: vi.fn(), get: (key: keyof typeof services) => services[key]},
    domain: {table: (name: string) => name === 'bindings'
      ? {get: bindings.get.bind(bindings), put: bindings.set.bind(bindings)} : conversations},
  })
  return {service, sessions, bindings, conversations, sessionController, ...services}
}

describe('Web 固定主控', () => {
  beforeEach(async () => {
    const home = await mkdtemp(join(tmpdir(), 'navi-home-'))
    vi.stubEnv('HOME', home)
    return async () => {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  })

  it('全新环境无需已有工作区，旧客户端传来的项目不影响默认目录', async () => {
    const { service, workspaceRegistry, sessionController } = harness()
    workspaceRegistry.list = () => []
    await service.openLead({ workspaceId: 'other' })
    const path = join(homedir(), 'Navi')
    expect((await stat(path)).isDirectory()).toBe(true)
    expect(workspaceRegistry.create).toHaveBeenCalledExactlyOnceWith(path)
    expect(sessionController.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'a', agentPreset: LEAD_PRESET })
    expect(sessionController.list).not.toHaveBeenCalled()
  })

  it('其他项目中的旧司南不被新工作区认领，已有绑定保留原工作区', async () => {
    const { service, sessions, bindings, workspaceRegistry } = harness()
    sessions.set('old', { agentPreset: LEAD_PRESET, blank: false })
    workspaceRegistry.create.mockResolvedValue({ id: 'navi', path: join(homedir(), 'Navi'), sessionIds: [] })
    expect(await service.openLead({})).toEqual({ sessionId: 'new' })
    bindings.set('lead', { sessionId: 'old' })
    expect(await service.openLead({})).toEqual({ sessionId: 'old' })
    expect(workspaceRegistry.create).toHaveBeenCalledOnce()
  })

  it('同名文件或无权访问时不回落到当前项目', async () => {
    const { service, sessionController, remoteAccess } = harness()
    const path = join(homedir(), 'Navi')
    await writeFile(path, '')
    await expect(service.openLead({workspaceId:'b'})).rejects.toThrow('无法创建司南工作区')
    await rm(path)
    remoteAccess.allows = () => false
    await expect(service.openLead({workspaceId:'b'})).rejects.toThrow('无法访问司南工作区')
    expect(sessionController.create).not.toHaveBeenCalled()
  })

  it('启动读取只返回可访问的现有绑定，不创建或认领', async () => {
    const { service, sessions, bindings, sessionController, remoteAccess } = harness()
    sessions.set('lead', { agentPreset: LEAD_PRESET, blank: false })
    expect(await service.leadBinding({})).toEqual({ sessionId: null })
    bindings.set('lead', { sessionId: 'lead' })
    expect(await service.leadBinding({})).toEqual({ sessionId: 'lead' })
    remoteAccess.allows = ({ kind }) => kind !== 'workspace'
    expect(await service.leadBinding({})).toEqual({ sessionId: null })
    remoteAccess.allows = () => false
    expect(await service.leadBinding({})).toEqual({ sessionId: null })
    expect(sessionController.create).not.toHaveBeenCalled()
    expect(sessionController.list).not.toHaveBeenCalled()
  })

  it('首次绑定不会把白日梦或断舍离维护会话认作司南', async () => {
    const { service, sessions } = harness()
    Object.assign(service, { declutter: { sessionId: 'cleanup' }, memory: { daydreamSessionId: 'memory' } })
    for (const id of ['memory', 'cleanup']) sessions.set(id, { agentPreset: LEAD_PRESET, blank: false })
    expect(await service.openLead({ workspaceId: 'a' })).toEqual({ sessionId: 'new' })
  })

  it('不同工作区并发进入只创建一次，归档后不自动另开', async () => {
    const {service, sessionController, workspaceRegistry} = harness()
    const results = await Promise.all(['a', 'b'].map(workspaceId => service.openLead({workspaceId})))
    expect(results).toEqual([{sessionId:'new'}, {sessionId:'new'}])
    expect(workspaceRegistry.create).toHaveBeenCalledOnce()
    expect(sessionController.list).not.toHaveBeenCalled()
    workspaceRegistry.archivedSessionIds.push('new')
    await expect(service.openLead({workspaceId:'a'})).rejects.toThrow('归档')
    expect(sessionController.create).toHaveBeenCalledOnce()
  })

  it('冷启动优先认领有任务的主控，新的历史记录和工作区变化不改写绑定', async () => {
    const {service, sessions, conversations, sessionController} = harness()
    sessions.set('old', {agentPreset: LEAD_PRESET, blank:false})
    sessions.set('recent', {agentPreset: LEAD_PRESET, blank:false})
    sessions.set('blank', {agentPreset: LEAD_PRESET, blank:true})
    conversations.set('c', {parentSessionId:'old'})
    expect(await service.openLead({workspaceId:'b'})).toEqual({sessionId:'old'})
    conversations.set('d', {parentSessionId:'recent'})
    expect(await service.openLead({})).toEqual({sessionId:'old'})
    expect(sessionController.create).not.toHaveBeenCalled()
  })

  it('被新会话复用时仅恢复空白主控，不改写已有普通对话', async () => {
    const {service, sessions, bindings, sessionController} = harness()
    bindings.set('lead',{sessionId:'empty'})
    sessions.set('empty',{agentPreset:'standard',blank:true})
    expect(await service.openLead({workspaceId:'b'})).toEqual({sessionId:'empty'})
    expect(sessionController.create).toHaveBeenCalledWith({agentPreset:LEAD_PRESET,workspaceId:'a',sessionId:'empty'})
    sessions.set('empty',{agentPreset:'standard',blank:false})
    await expect(service.openLead({workspaceId:'b'})).rejects.toThrow('固定会话的预设已更改')
    expect(sessionController.create).toHaveBeenCalledOnce()
    expect(sessions.get('empty')?.agentPreset).toBe('standard')
  })

  it('冷恢复期间预设延迟就绪时沿用绑定', async () => {
    const { service, sessions, bindings, sessionController, sessionQuery } = harness()
    bindings.set('lead', { sessionId: 'lead' })
    sessions.set('lead', { agentPreset: LEAD_PRESET, blank: true })
    vi.spyOn(sessionQuery, 'observeSession').mockResolvedValueOnce(await sessionQuery.observeSession('missing'))
    expect(await service.openLead({})).toEqual({ sessionId: 'lead' })
    expect(sessionController.create).not.toHaveBeenCalled()
  })

  it('未完成投影的候选不会挡住已有司南，已绑定会话则等待原投影就绪', async () => {
    const { service, sessions, bindings, sessionController } = harness()
    sessions.set('lead', { agentPreset: LEAD_PRESET, blank: false })
    sessions.set('loading', { blank: false })
    expect(await service.openLead({ workspaceId: 'a' })).toEqual({ sessionId: 'lead' })
    bindings.set('lead', { sessionId: 'loading' })
    await expect(service.openLead({ workspaceId: 'a' })).rejects.toThrow('会话预设尚未加载')
    expect(sessionController.create).not.toHaveBeenCalled()
  })
})
