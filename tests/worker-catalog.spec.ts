import { describe, expect, it, vi } from 'vitest'
import { LEAD_PRESET, WorkerCatalog, WORKER_PRESET } from '../src/workers/catalog.ts'
import { conversationSchema, createConversation, dispatchInputSchema } from '../src/types.ts'
import { buildPresetDefinitions } from '../src/presets.ts'
import { renderWorkerCapabilityIndex } from '../src/messages.ts'
import { OrchestratorService } from '../src/service.ts'

const conversation = () => createConversation({ id: 'conv', parentSessionId: 'lead', childSessionId: 'worker', title: '测试' })

describe('Worker 目录', () => {
  it('缺省类型和 general 迁移到 common，未知历史类型可读', () => {
    const { type: _type, preset: _preset, ...legacy } = conversation()
    expect(conversationSchema.parse(legacy)).toMatchObject({ type: 'common', preset: WORKER_PRESET })
    expect(conversationSchema.parse({ ...legacy, mode: 'general' })).toMatchObject({ type: 'common', preset: WORKER_PRESET })
    expect(conversationSchema.parse({ ...legacy, mode: 'removed' }).type).toBe('removed')
    expect(buildPresetDefinitions().map(preset => preset.id)).toEqual([LEAD_PRESET, WORKER_PRESET])
  })

  it('派发输入保留省略，目录拒绝未加载、损坏、停用、改绑和冲突', async () => {
    const args = { subject: '测试', prompt: '测试', conversationId: 'conv' }
    expect(dispatchInputSchema.parse(args).type).toBeUndefined()
    expect(dispatchInputSchema.parse({ ...args, type: 'test-design' }).type).toBe('test-design')
    expect(dispatchInputSchema.safeParse({ ...args, mode: 'general' }).success).toBe(false)
    const catalog = new WorkerCatalog([
      { type: 'test-design', preset: 'design-agent' },
      { type: 'missing', preset: 'missing-agent' },
      { type: 'broken', preset: 'broken-agent' },
      { type: 'disabled', preset: 'disabled-agent', enabled: false },
    ])
    const presets = [
      { id: WORKER_PRESET }, { id: 'design-agent', name: '测试设计' },
      { id: 'broken-agent', broken: '依赖未加载' }, { id: 'disabled-agent' },
    ]
    const load = async (id: string) => {
      const found = presets.find(item => item.id === id)
      if (!found) throw new Error('preset not found')
      return found
    }
    const available = await catalog.available(async () => presets)
    expect(available.map(item => item.type)).toEqual(['common', 'test-design'])
    expect(renderWorkerCapabilityIndex({ tools: [], skills: [] }, available)).toContain('test-design（测试设计）')
    expect(await catalog.resolve(load)).toEqual({ type: 'common', preset: WORKER_PRESET, taskTodo: true })
    expect(await catalog.resolve(load, 'test-design')).toEqual({ type: 'test-design', preset: 'design-agent', taskTodo: false })
    await expect(catalog.resolve(load, 'missing')).rejects.toThrow('preset not found')
    await expect(catalog.resolve(load, 'broken')).rejects.toThrow('不可用')
    await expect(catalog.resolve(load, 'disabled')).rejects.toThrow('不可用')
    await expect(catalog.resolve(load, undefined, { type: 'test-design', preset: 'old-agent' })).rejects.toThrow('绑定不匹配')
    expect(() => new WorkerCatalog([{ type: 'test-design', preset: LEAD_PRESET }])).toThrow('冲突')
  })

  it('复用的类型和宿主预设校验先于换模型、中断或落库', async () => {
    const service = Object.create(OrchestratorService.prototype)
    const refresh = vi.fn(), write = vi.fn()
    Object.assign(service, {
      workerCatalog: new WorkerCatalog(),
      hostCtx: { agentPresets: { resolve: async (id: string) => ({ id }), composedPreset: () => 'wrong' } },
      withAgent: (_: string, callback: (agent: unknown) => void) => callback({ options: {}, session: { header: { agentPreset: WORKER_PRESET } } }),
      conversationById: conversation, refreshWorkerModelIfUnavailable: refresh, putPair: write,
    })
    await expect(service.provisionDispatch({ conversationId: 'conv', type: 'test-design' }, {}, 'lead')).rejects.toThrow('不能变更')
    await expect(service.provisionDispatch({ conversationId: 'conv' }, {}, 'lead')).rejects.toThrow('预设与绑定不匹配')
    expect(refresh).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })
})
