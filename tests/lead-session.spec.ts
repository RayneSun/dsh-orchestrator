import { describe, expect, it, vi } from 'vitest'
import { OrchestratorService } from '../src/service.ts'
import { LEAD_PRESET } from '../src/workers/catalog.ts'

function harness() {
  const sessions = new Map<string, {agentPreset?: string; blank: boolean}>()
  const bindings = new Map<string, {sessionId: string}>()
  const conversations = new Map<string, {parentSessionId: string}>()
  const workspaceRegistry = {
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
    workspaceRegistry, remoteAccess: {allows: () => true},
    sessionQuery: {observeSession: async (id: string) => ({
      projections: {values: {agentPreset: sessions.get(id)?.agentPreset, sessionListMetadata: sessions.get(id)}},
      [Symbol.dispose]() {},
    })},
  }
  const service: OrchestratorService = Object.assign(Object.create(OrchestratorService.prototype), {
    ready: Promise.resolve(), chain: Promise.resolve(),
    hostCtx: {sessionController, get: (key: keyof typeof services) => services[key]},
    domain: {table: (name: string) => name === 'bindings'
      ? {get: bindings.get.bind(bindings), put: bindings.set.bind(bindings)} : conversations},
  })
  return {service, sessions, bindings, conversations, workspaceRegistry, sessionController}
}

describe('Web 固定主控', () => {
  it('不同工作区并发进入只创建一次，归档后不自动另开', async () => {
    const {service, sessionController, workspaceRegistry} = harness()
    const results = await Promise.all(['a', 'b'].map(workspaceId => service.openLead({workspaceId})))
    expect(results).toEqual([{sessionId:'new'}, {sessionId:'new'}])
    expect(sessionController.list).toHaveBeenCalledOnce()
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
    expect(await service.openLead({workspaceId:'b'})).toEqual({sessionId:'new'})
    expect(sessions.get('empty')?.agentPreset).toBe('standard')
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
