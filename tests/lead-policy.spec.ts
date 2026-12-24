import { interactionFixture } from './helpers/interaction.ts'
import { describe, expect, it, vi } from 'vitest'
import { renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import { LEAD_PRESET, WorkerCatalog, WORKER_PRESET } from '../src/workers/catalog.ts'
import { OrchestratorService } from '../src/service.ts'
import { createConversation, createTask, type ConversationRecord, type TaskRecord } from '../src/types.ts'

describe('Lead roster 提示词', () => {
  it('任务结果等动态文本中的模板花括号按字面渲染', async () => {
    const sections = new Map<string, { name: string, text: () => string, interpolate?: boolean }>()
    const service = Object.create(OrchestratorService.prototype)
    Object.assign(service, {
      installed: new Map(),
      resetInstalled: async () => {},
      leadTools: () => [],
      workerCatalog: new WorkerCatalog(),
      conversations: () => new Map([['conv', {
        parentSessionId: 'lead', type: 'common',
        id: 'conv', state: 'idle', title: '标题 {{ }}', outline: { summary: '摘要 {{unknown}}' },
        createdAt: '2026-11-11T00:00:00.000Z', updatedAt: '2026-11-11T00:00:00.000Z',
        activeTaskId: null, lastTaskId: 'task',
      }]]),
      taskById: () => ({ status: 'completed', prompt: '需求 {{ }}', result: '结果 {{ }} 与 {{unknown}}' }),
      schedulesOf: () => [{ status: 'pending', title: '日程 {{ }}' }],
      hostCtx: {
        on: () => () => {},
        agentPresets: { list: async () => [{ id: WORKER_PRESET }], composedPreset: () => LEAD_PRESET },
        get: (name: string) => name === 'dshMasterInteraction' ? interactionFixture().core : undefined,
        logger: { warn: vi.fn() },
      },
    })
    const agent = { options: {}, session: { id: 'lead', header: {} }, ctx: {
      tools: { include: () => () => {}, register: () => () => {}, restrict: () => () => {} },
      systemPrompt: { section: () => () => {}, context: (section: { name: string, text: () => string, interpolate?: boolean }) => {
        sections.set(section.name, section)
        return () => {}
      } },
      on: () => () => {},
    } }

    await service.configurePreset(agent)
    const roster = sections.get('orchestrator:roster')!
    const rendered = renderContextSnapshot({
      sections: [],
      contexts: [{ name: roster.name, text: roster.text(), interpolate: roster.interpolate }], tools: [], variables: {}, systemUpdates: () => [],
    })
    expect(rendered).toContain('结果 {{ }} 与 {{unknown}}')
    expect(rendered).toContain('需求 {{ }}')
    expect(rendered).toContain('标题 {{ }}')
    expect(rendered).toContain('日程 {{ }}')
  })
})
describe('Worker 模块能力描述', () => {
  it('只展示能力齐备且为通用执行启用的模块描述', async () => {
    const service = Object.create(OrchestratorService.prototype)
    const common = {}
    const standard = {}
    const { core } = interactionFixture()
    const source = new Set(['notes_search'])
    const yaml = `schemaVersion: 1
name: '@example/notes'
description: 查询工作笔记
targets:
  lead: { tools: [notes_search] }
  worker: { tools: [notes_search] }
`
    let documents = [{ yaml, enabled: ['lead'] }]
    Object.assign(service, {
      configRefs: { capabilityModules: { get: () => documents } },
      hostCtx: {
        agentPresets: { acquireScope: async (id: string) => ({
          key: id === WORKER_PRESET ? common : standard, [Symbol.asyncDispose]: async () => {},
        }) },
        get: (name: string) => name === 'tools' ? {
          getAll: () => [{ name: 'skill' }],
          get: (tool: string, key: object) => key === standard && source.has(tool),
        } : name === 'dshMasterInteraction' ? core : undefined,
        logger: { warn: vi.fn() },
      },
    })
    expect(await service.discoverWorkerModuleDescriptions()).toEqual([])
    documents = [{ yaml, enabled: ['worker'] }]
    expect(await service.discoverWorkerModuleDescriptions()).toEqual(['查询工作笔记'])
    source.clear()
    expect(await service.discoverWorkerModuleDescriptions()).toEqual([])
  })
})

describe('Lead roster 动态任务信息', () => {
  function fixture() {
    const conversation: ConversationRecord = {
      ...createConversation({ id: 'conv', childSessionId: 'worker', parentSessionId: 'lead', title: '体检预约' }),
      state: 'running',
      activeTaskId: 'task',
      lastTaskId: 'task',
      outline: { summary: '不应再展示的主题链' },
    }
    const task: TaskRecord = {
      ...createTask({
        id: 'task', parentSessionId: 'lead', conversationId: 'conv', predecessorTaskId: null,
        subject: '体检预约', prompt: '对比两家机构，\n给出预约建议',
      }),
      status: 'running',
      header: '查机构',
      progressNote: '已查到 2 家',
    }
    const conversations = new Map([[conversation.id, conversation], ['other', { ...conversation, parentSessionId: 'another-lead', title: '不属于该 Lead' }]])
    const service = Object.create(OrchestratorService.prototype)
    Object.assign(service, {
      conversations: () => conversations,
      taskById: (id: string) => id === task.id ? task : undefined,
      schedulesOf: () => [],
    })
    return { conversation, conversations, task, render: () => service.renderRoster('lead') }
  }

  it('进行中展示需求与最新进展，每次渲染重新读取任务记录', () => {
    const { task, render } = fixture()
    const first = render()
    expect(first).toContain('当前需求：对比两家机构， 给出预约建议 [running]｜进展：查机构 — 已查到 2 家')
    expect(first).not.toContain('主题链')
    expect(first).not.toContain('不属于该 Lead')
    expect(first).not.toContain('｜创建')
    expect(first).not.toContain('进行中：体检预约')

    task.header = '已查3家'
    task.progressNote = '正在核对周末号源'
    const refreshed = render()
    expect(refreshed).toContain('进展：已查3家 — 正在核对周末号源')
    expect(refreshed).not.toContain('查机构 — 已查到 2 家')
  })

  it('按会话和当前任务的最近更新时间倒序排列', () => {
    const { conversation, conversations, task, render } = fixture()
    conversation.createdAt = conversation.updatedAt = '2026-11-01T00:00:00.000Z'
    task.updatedAt = '2026-11-02T00:00:00.000Z'
    const later = createConversation({ id: 'later', childSessionId: 'other-worker', parentSessionId: 'lead', title: '续签合同' })
    later.createdAt = later.updatedAt = '2026-11-03T00:00:00.000Z'
    conversations.set(later.id, later)

    expect(render().split('\n')[1]).toMatch(/^- later /)

    task.updatedAt = '2026-11-04T00:00:00.000Z'
    expect(render().split('\n')[1]).toMatch(/^- conv /)
  })

  it('完成和失败分别展示最近结果与错误', () => {
    const { conversation, task, render } = fixture()
    conversation.state = 'idle'
    conversation.activeTaskId = null
    task.status = 'completed'
    task.result = '推荐爱康。\n周末可约'
    expect(render()).toContain('最近需求：对比两家机构， 给出预约建议 [completed]｜结果：推荐爱康。 周末可约')

    task.status = 'failed'
    task.error = '预约接口连续超时'
    expect(render()).toContain('[failed]｜错误：预约接口连续超时')
  })

  it('待操作展示结构化问题而非进行中进展', () => {
    const { conversation, task, render } = fixture()
    conversation.state = 'input_required'
    task.status = 'input_required'
    task.questions = [
      { id: 'q1', question: '选择哪家机构？' },
      { id: 'q2', question: '选择哪天？' },
      { id: 'q3', question: '是否需要发票？' },
    ]
    const roster = render()
    expect(roster).toContain('待操作：选择哪家机构？；选择哪天？…')
    expect(roster).not.toContain('是否需要发票？')
    expect(roster).not.toContain('当前需求：')
  })
})
