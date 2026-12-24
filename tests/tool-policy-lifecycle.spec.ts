import { interactionFixture } from './helpers/interaction.ts'
import { createSystemMessage, createUserMessage, LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm'
import { WorkerCatalog, WORKER_PRESET } from '../src/workers/catalog.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply as persona } from '@deepseek-ai/dsh-persona'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { apply as applyRuntime } from '../src/workers/preset-runtime.ts'
import { OrchestratorService } from '../src/service.ts'
import { installLeadToolPolicy, leadToolAllowList } from '../src/lead-policy.ts'
import { buildPresetDefinitions, LEAD_PRESET } from '../src/presets.ts'
import { LEAD_PROMPT } from '../src/messages.ts'
import { agentSurface } from './helpers/agent-surface.ts'
import * as fsTools from '@deepseek-ai/dsh-tool-fs'
import * as searchTools from '@deepseek-ai/dsh-tool-fs-search'
import * as webTools from '@deepseek-ai/dsh-tool-web'
import * as presentTools from '@deepseek-ai/dsh-tool-present'
import { leadCapabilities } from '../src/capabilities.ts'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { AgentToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { installSkillHistoryPolicy } from '../src/workers/common-policy.ts'
import type { ModuleDocument } from '../src/workers/modules.ts'
import { activateConversation } from '../src/state-machine.ts'
import { createConversation, createTask, type TaskRecord } from '../src/types.ts'
import { taskPausedEvent } from '../src/interaction.ts'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose() })

it('子会话刚结束即收到真人消息时，在首轮捕获前恢复四个工具并结算原任务', async () => {
  const f = await agentSurface()
  cleanup.push(f.dispose)
  const { core, requests, updates } = interactionFixture()
  const worker = f.agent
  const childId = worker.session.id
  Object.assign(worker.session.header, { agentPreset: WORKER_PRESET })
  const conv = activateConversation(createConversation({
    id: 'conv', childSessionId: childId, parentSessionId: 'main', title: '季度汇报', workspaceDir: '/tmp/project',
  }), 'task')
  const task: TaskRecord = { ...createTask({
    id: 'task', parentSessionId: 'main', conversationId: conv.id, predecessorTaskId: null, prompt: '制作汇报', subject: '汇报',
  }), status: 'running' }
  const tasks = new Map([[task.id, task]])
  const conversations = new Map([[conv.id, conv]])
  const pauseWrite = Promise.withResolvers<void>()
  const service = Object.assign(Object.create(OrchestratorService.prototype), {
    chain: Promise.resolve(), ready: Promise.resolve(), installed: new Map(), workerCatalog: new WorkerCatalog(),
    configRefs: { capabilityModules: { get: () => [{ enabled: ['worker'], yaml: `
schemaVersion: 1
name: test-handoff
targets:
  worker:
    tools: [handoff]
` }] } },
    workerExecutions: new Map(), pendingTodoSteps: new Map(), todoTimers: new Map(), activeScheduleIds: new Map(),
    conversations: () => ({ get: conversations.get.bind(conversations), entries: conversations.entries.bind(conversations),
      put: async (id: string, value: typeof conv) => { conversations.set(id, value) } }),
    tasks: () => ({ get: tasks.get.bind(tasks), entries: tasks.entries.bind(tasks), put: async (id: string, value: TaskRecord) => {
      if (value.status === 'paused') await pauseWrite.promise
      tasks.set(id, value)
    } }),
    schedules: () => new Map(), queueScheduleMarkSync: vi.fn(), emitChanged: vi.fn(), deliverPendingTask: vi.fn(),
    hostCtx: {
      agentPresets: { composedPreset: () => WORKER_PRESET, resolve: async (id: string) => ({ id }) },
      get: (name: string) => name === 'dshMasterInteraction' ? core : f.ctx.get(name),
      on: f.ctx.on.bind(f.ctx), logger: { warn: vi.fn() },
    },
  })
  await service.configureWorker(worker)
  const tracker = service.workerExecutions.get(childId)
  const signal = new AbortController().signal
  const scope = agentEvents(f.ctx, worker)
  const event = (type: string, data: object) => service.onWorkerSessionEvent(childId, { type, data })
  Object.assign(worker.session, { append(type: string, data: object) { event(type, data); return { seq: 1 } } })
  const submit = createUserMessage({
    source: { kind: 'orchestrator', form: 'notice', summary: '派发' }, content: [{ type: 'text', text: '制作汇报' }],
  })
  tracker.enqueue(submit.id, task.id)
  event('turn/start', { turn: 1 })
  scope.emit('agent/inbox/claimed', { message: submit, turn: 1 })
  event('user/message', submit)
  const dispatchExecution = tracker.active()
  const handoff = defineTool({
    name: 'handoff', description: '保存草稿并交接', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (_args, exec) => {
      const origin = { sessionId: childId, callId: exec.callId, rootCallId: exec.rootCallId }
      requests.push({ ...origin, status: 'resolved', requestId: 'request', card: { title: '确认大纲' }, result: { status: 'succeeded' } })
      updates.push({ ...origin, eventId: 'handoff:1', update: { status: taskPausedEvent, version: 1,
        payload: { requestId: 'request', reason: '等待调整大纲', instruction: '打开原会话并发送。' } } })
      exec.concludeTurn()
      return '草稿已保存'
    },
  })
  const registry = new AgentToolRegistry()
  registry.register(handoff)
  registry.set(worker, [handoff.name])
  const disposeHandoff = worker.ctx.tools.include(registry)
  cleanup.push(async () => { disposeHandoff() })
  const runTool = (toolStep: ToolStep, turn: number, name: string, args = '{}') => f.ctx.tools.execute({
    agent: worker, signal, toolStep, log: { turn, step: 1 },
    calls: [{ type: 'tool-call', id: `call-${turn}-${name}` as ToolCallId, name, arguments: args }],
  })
  const oldTools = ToolStep.capture(f.ctx.tools, worker)
  expect((await runTool(oldTools, 1, handoff.name)).concluded).toBe(true)
  event('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(f.names().filter(name => name.startsWith('task_'))).toEqual([])

  const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] })
  const reminder = createUserMessage({
    source: { kind: 'schedule' } as unknown as Parameters<typeof createUserMessage>[0]['source'],
    content: [{ type: 'text', text: '提醒' }],
  })
  event('turn/start', { turn: 2 })
  scope.emit('agent/inbox/claimed', { message: reminder, turn: 2 })
  scope.emit('agent/inbox/claimed', { message: user, turn: 2 })
  const toolStep = ToolStep.capture(f.ctx.tools, worker)
  const assembly = await f.ctx.systemPrompt.assemble({ scope: worker, toolStep })
  expect(assembly.tools.map(tool => tool.name).filter(name => name.startsWith('task_')).sort())
    .toEqual(['task_completed', 'task_failed', 'task_running', 'task_todo'])
  expect(renderPrompt(assembly)).toContain('# 任务上报')
  expect(tracker.active().id).not.toBe(dispatchExecution.id)
  const preStep = scope.waterfall('agent/pre-step', {
    turn: 2, step: 1, messages: [reminder, user], signal, modelSelection: { provider: 'test', model: 'test' },
  }, async () => ({ kind: 'enter' as const, messages: [reminder, user] }))
  pauseWrite.resolve()
  await expect(preStep).resolves.toMatchObject({ kind: 'enter' })
  expect(conversations.get(conv.id)).toMatchObject({ state: 'paused', activeTaskId: task.id })
  expect(service.snapshotFor('main').tasks[0]).not.toHaveProperty('pauseSource')
  expect(service.snapshotFor('main').tasks[0].pauseRequestId).toBe('request')
  expect(service.deliverPendingTask).not.toHaveBeenCalled()

  event('user/message', reminder)
  event('user/message', user)
  await tracker.active().resumeCommit
  expect(tasks.get(task.id)).toMatchObject({ status: 'running', lastResumedAt: expect.any(String) })
  expect(service.snapshotFor('main').tasks[0]).not.toHaveProperty('pauseRequestId')
  expect(conversations.get(conv.id)).toMatchObject({ state: 'running', activeTaskId: task.id })
  expect(service.managedWorkerWorkspace(worker)).toBe('/tmp/project')
  expect(service.emitChanged).toHaveBeenCalledTimes(2)
  expect((await runTool(oldTools, 2, 'task_running')).results[0].result.isError).toBe(true)
  expect((await runTool(toolStep, 2, 'task_completed', '{"result":"交付完成"}')).concluded).toBe(true)
  expect(tasks.get(task.id)).toMatchObject({ status: 'completed', result: '交付完成' })
  expect(service.deliverPendingTask).toHaveBeenCalledOnce()
})

async function fixture() {
  const surface = await agentSurface()
  cleanup.push(surface.dispose)
  for (const name of leadToolAllowList()) surface.register(name, surface.presetScope.ctx)
  for (const name of ['bash', 'write', 'edit', 'skill', 'todo_write', 'render_ui']) surface.register(name)
  const service = Object.create(OrchestratorService.prototype)
  Object.assign(service, {
    installed: new Map(), todoTimers: new Map(), pendingTodoSteps: new Map(),
    workerCatalog: new WorkerCatalog(),
    conversations: () => new Map(),
    hostCtx: {
      get: (name: string) => name === 'dshMasterInteraction' ? interactionFixture().core : surface.ctx.get(name),
      agentPresets: {
        list: async () => [{ id: WORKER_PRESET }],
        composedPreset: () => LEAD_PRESET,
        async acquireScope(id: string) {
          if (id !== WORKER_PRESET) throw new Error('未加载标准模式')
          return { key: {}, [Symbol.asyncDispose]: async () => {} }
        },
      },
      on: surface.ctx.on.bind(surface.ctx), logger: { warn: vi.fn() },
    },
  })
  const config = buildPresetDefinitions().find(item => item.id === LEAD_PRESET)!.plugins.find(row => row.id === 'persona')!.config
  persona(surface.presetScope.ctx, config as any)
  return { ...surface, service }
}

describe('真实 DSH Lead 装配', () => {
  it('真实首方插件按能力配置挂载，原生执行器允许读取并拒绝隐藏的修改工具', async () => {
    const mutation = vi.fn(async () => 'should never execute')
    let webReady = true
    const f = await agentSurface({
      fs: {
        resolve: async (path: string) => path,
        stat: async () => ({ type: 'file', size: 12 }),
        readText: async () => 'hello world\n', processPath: (path: string) => path,
      },
      workingDirectory: { ensure: async () => '/tmp' },
      attachments: {}, subprocess: {}, agents: { list: () => [f.agent] },
      web: { searchReady: () => webReady, fetchReady: () => webReady },
    })
    cleanup.push(f.dispose)
    Object.assign(f.agent, { model: { current: () => ({ provider: 'probe', model: 'probe' }) } })
    const plugins = [fsTools, searchTools, webTools, presentTools]
    for (const capability of leadCapabilities) {
      const plugin = plugins.find(plugin => capability.plugin.name.endsWith('/dsh-' + plugin.name))!
      const config = Reflect.apply(plugin.Config, plugin, [capability.plugin.config ?? {}])
      await plugin.apply(f.presetScope.ctx, config)
    }
    await vi.waitFor(() => expect(f.names()).toContain('web_search'))
    expect(f.names()).toEqual([...leadToolAllowList(), 'write', 'edit'].sort())
    f.ctx.tools.register({ ...f.ctx.tools.get('read', f.agent)!, name: 'write', execute: mutation })
    await installLeadToolPolicy(f.agent as Agent, vi.fn())
    const admitted = async () => {
      const tools = ToolStep.capture(f.ctx.tools, f.agent)
      return tools.declarations.map(tool => tool.name).sort()
    }
    expect(await admitted()).toEqual(leadToolAllowList().sort())
    webReady = false
    f.ctx.emit('web/providers-changed')
    await vi.waitFor(async () => expect(await admitted()).toEqual(leadToolAllowList().filter(name => !name.startsWith('web_')).sort()))
    const result = await f.ctx.tools.execute({
      agent: f.agent as Agent, signal: AbortSignal.timeout(5000),
      calls: [
        { type: 'tool-call', id: 'read' as ToolCallId, name: 'read', arguments: '{"file_path":"/tmp/test.txt"}' },
        { type: 'tool-call', id: 'write' as ToolCallId, name: 'write', arguments: '{"file_path":"/tmp/test.txt"}' },
      ],
    })
    expect(result.results[0].result, JSON.stringify(result.results[0].result)).not.toMatchObject({ isError: true })
    expect(JSON.stringify(result.results[0].result)).toContain('hello world')
    expect(result.results[1].result.isError).toBe(true)
    expect(mutation).not.toHaveBeenCalled()
  })

  it('只暴露固定继承工具与自身编排/提问，晚注册普通工具仍默认隐藏', async () => {
    const f = await fixture()
    await f.service.configurePreset(f.agent)
    const expected = [...leadToolAllowList(), 'orchestrator_dispatch', 'orchestrator_get', 'request_user_input'].sort()
    expect(f.names()).toEqual(expected)
    f.register('third_party_future_tool')
    expect(f.names()).toEqual(expected)
    // own scope 是平台明确的例外，不能将继承掩码宣传为任意插件隔离。
    f.register('third_party_own_tool', f.agent.ctx)
    expect(f.names()).toContain('third_party_own_tool')
    expect(f.ctx.tools.get('bash', f.agent)).toBeUndefined()
    const assembly = await f.ctx.systemPrompt.assemble({ scope: f.agent })
    expect(assembly.tools.map(tool => tool.name).sort()).toEqual(f.names())
  })

  it('只保留主控系统指令与获准的运行时上下文', async () => {
    const f = await fixture()
    f.ctx.systemPrompt.section({ name: 'third-party-guide', order: 99, text: '普通插件说明' })
    f.ctx.systemPrompt.context({ name: 'harness:source', order: 100, text: '可选宿主源码' })
    f.ctx.systemPrompt.context({ name: 'working-directory:current', order: 1, text: '/workspace', required: true })
    f.ctx.systemPrompt.context({ name: 'third-party-required', order: 2, text: '第三方必需事实', required: true })
    await f.service.configurePreset(f.agent)
    const assembly = await f.ctx.systemPrompt.assemble({ scope: f.agent })
    expect(renderPrompt(assembly)).toContain(LEAD_PROMPT)
    expect(assembly.sections.map(section => section.name)).not.toContain('third-party-guide')
    expect(assembly.contexts.filter(item => item.text).map(item => item.name)).toEqual(['working-directory:current', 'orchestrator:roster'])
    expect(renderPrompt(assembly)).toContain('可派发类型：common')
    expect(renderPrompt(assembly)).not.toContain('ppt（')
  })

  it('Lead 在原会话下一次推理刷新 Worker 目录，派发参数不保留装配时的枚举', async () => {
    const f = await fixture()
    const session = await f.createSession('lead')
    Object.assign(f.agent, { session })
    const oldSection = { name: 'orchestrator:worker-capabilities', text: '## Worker 环境能力索引\n\n- 工具：bash' }
    session.append('user/message', createUserMessage({
      source: { kind: 'runtime-context', form: 'snapshot', sections: [oldSection] } as unknown as
        Parameters<typeof createUserMessage>[0]['source'],
      content: [{ type: 'text', text: oldSection.text }],
    }), { surfaceOp: 'append' })
    const presets = [{ id: WORKER_PRESET }]
    f.service.workerCatalog = new WorkerCatalog([{ type: 'design', preset: 'design-agent' }])
    f.service.hostCtx.agentPresets.list = async () => presets
    await f.service.configurePreset(f.agent)
    const signal = AbortSignal.timeout(5000)
    const currentPrompt = async () => {
      const context = { scope: f.agent }
      const accepted = await f.ctx.systemPrompt.assemble(context)
      await f.agent.ctx.waterfall('agent/pre-step', {
        agent: f.agent, messages: [], turn: 1, step: 1, signal, modelSelection: { provider: 'test', model: 'test' },
      }, async () => ({ kind: 'enter' as const, messages: [] }))
      return renderPrompt(accepted)
    }
    expect(await currentPrompt()).not.toContain('；design')
    expect(JSON.stringify(session.deriveMessages())).not.toContain('Worker 环境能力索引')
    presets.push({ id: 'design-agent' })
    expect(await currentPrompt()).toContain('common（文件、开发、联网、文档、可视化与定时任务）；design')
    presets.pop()
    expect(await currentPrompt()).not.toContain('；design')
    const parameters = f.ctx.tools.get('orchestrator_dispatch', f.agent)?.parameters
    expect(parameters).toMatchObject({ properties: { type: { type: 'string' } } })
    expect(parameters).not.toHaveProperty('properties.type.enum')
  })

  it('重装只保留一组注册，空掩码覆盖 teardown 窗口，卸载释放所有策略', async () => {
    const f = await fixture()
    await f.service.configurePreset(f.agent)
    const before = f.names()
    const reset = f.service.resetInstalled.bind(f.service)
    f.service.resetInstalled = async (id: string) => {
      const teardown = reset(id)
      expect(f.names()).toEqual([])
      await teardown
    }
    await f.service.configurePreset(f.agent)
    expect(f.names()).toEqual(before)
    f.service.resetInstalled = reset
    await reset('lead')
    expect(f.names()).toContain('bash')
    expect(f.names()).not.toContain('orchestrator_dispatch')
  })

  it('并发 configure 串行重装，不重复注册或遗留空掩码', async () => {
    const f = await fixture()
    await Promise.all([f.service.configurePreset(f.agent), f.service.configurePreset(f.agent)])
    expect(f.names()).toEqual([...leadToolAllowList(), 'orchestrator_dispatch', 'orchestrator_get', 'request_user_input'].sort())
    expect(f.service.presetConfigurations.size).toBe(0)
  })

  it('切出主控时取消派发和路由工具，旧工具引用也不能执行，切回后恢复', async () => {
    const f = await fixture()
    f.service.conversationByChild = () => undefined
    await f.service.configureAgent(f.agent)
    const dispatch = f.ctx.tools.get('orchestrator_dispatch', f.agent)!
    expect(dispatch).toBeDefined()
    const args = { subject: '验证派发', prompt: '执行测试' }

    f.service.hostCtx.agentPresets.composedPreset = () => 'standard'
    await expect(dispatch.execute(args, { agent: f.agent } as ToolRunContext)).rejects.toThrow('仅在主控预设')
    await f.service.configureAgent(f.agent)
    expect(f.names()).not.toContain('orchestrator_dispatch')
    expect(f.names()).not.toContain('orchestrator_get')
    expect(f.names()).toContain('write')

    f.service.hostCtx.agentPresets.composedPreset = () => LEAD_PRESET
    await f.service.configureAgent(f.agent)
    expect(f.names()).toContain('orchestrator_dispatch')
    expect(f.names()).not.toContain('write')
    await expect(dispatch.execute(args, {} as ToolRunContext)).rejects.toThrow('仅在主控预设')
  })

  it('Lead 正常装配且不继承独立安装的记忆工具', async () => {
    const f = await fixture()
    f.register('memory_search')
    f.register('memory_read')
    await f.service.configurePreset(f.agent)
    expect(f.names()).not.toContain('memory_search')
    expect(f.names()).not.toContain('memory_read')
    expect(f.names()).toContain('read')
    expect(f.service.hostCtx.logger.warn).not.toHaveBeenCalled()
  })

  it('必需工具缺失不能静默求交，退化后自身路由工具仍保留', async () => {
    const f = await agentSurface(); cleanup.push(f.dispose)
    f.register('orchestrator_dispatch', f.agent.ctx)
    const warn = vi.fn()
    const release = await installLeadToolPolicy(f.agent as any, warn)
    expect(f.names()).toEqual(['orchestrator_dispatch'])
    f.register('new_tool')
    expect(f.names()).toEqual(['orchestrator_dispatch'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('read'))
    release()
    expect(f.names()).toContain('new_tool')
  })

  it('加载时序短暂缺失有界重试，不建立常驻监听', async () => {
    const f = await agentSurface(); cleanup.push(f.dispose)
    const policy = installLeadToolPolicy(f.agent as any, vi.fn())
    for (const name of leadToolAllowList()) f.register(name)
    await policy
    expect(f.names()).toEqual(leadToolAllowList().sort())
  })

  it('空 allow 也失败时向上传播，不能用 guard 冒充隐藏', async () => {
    const agent = { ctx: { tools: { restrict: () => { throw new Error('registry unavailable') } } } }
    await expect(installLeadToolPolicy(agent as any, vi.fn())).rejects.toThrow('registry unavailable')
  })
})

it('专用 Worker 获得 Core 的 create_ui 和 genui 技能，沿用已有的 skill 工具', async () => {
  const removeSkill = vi.fn()
  const registerSkill = vi.fn(() => removeSkill)
  const f = await agentSurface({ skills: { register: registerSkill } })
  cleanup.push(f.dispose)
  const { core } = interactionFixture()
  let preset = 'design-agent'
  const service = Object.assign(Object.create(OrchestratorService.prototype), {
    installed: new Map(), todoTimers: new Map(), pendingTodoSteps: new Map(),
    workerCatalog: new WorkerCatalog([{ type: 'test-design', preset: 'design-agent' }]),
    conversationByChild: () => undefined,
    hostCtx: {
      agentPresets: { composedPreset: () => preset, serviceFor: vi.fn() },
      get: (name: string) => name === 'dshMasterInteraction' ? core : f.ctx.get(name),
    },
  })

  await service.configureAgent(f.agent)
  expect(f.names()).toEqual(['create_ui', 'skill'])
  expect(registerSkill).toHaveBeenCalledWith({ ...core.genui, provider: 'dsh-orchestrator' })
  const { results } = await f.ctx.tools.execute({
    agent: f.agent, signal: AbortSignal.timeout(5000),
    calls: [{ type: 'tool-call', id: 'genui-skill' as ToolCallId, name: 'skill', arguments: '{"name":"genui"}' }],
  })
  expect(results[0].result).toMatchObject({ isError: false, value: core.genui.content })

  await service.resetInstalled(f.agent.session.id)
  f.register('skill', f.presetScope.ctx)
  const nativeSkill = f.ctx.tools.get('skill', f.agent)
  preset = 'design-agent'
  await service.configureAgent(f.agent)
  expect(f.ctx.tools.get('skill', f.agent)).toBe(nativeSkill)
  expect(f.names()).toEqual(['create_ui', 'skill'])
  expect(registerSkill).toHaveBeenCalledTimes(2)

  service.hostCtx.agentPresets.serviceFor.mockReturnValue({ list: async () => [] })
  await service.configureAgent(f.agent)
  expect(f.names()).toEqual(['skill'])
  expect(registerSkill).toHaveBeenCalledTimes(2)

  preset = 'standard'
  await service.configureAgent(f.agent)
  expect(f.names()).toEqual(['skill'])
  expect(removeSkill).toHaveBeenCalledTimes(2)
})

it('Worker 动态 deny 仍隐藏禁止类别，后装普通工具默认开放，卸载清理监听', async () => {
  const f = await agentSurface(); cleanup.push(f.dispose)
  const service = Object.create(OrchestratorService.prototype)
  Object.assign(service, {
    installed: new Map(), todoTimers: new Map(), pendingTodoSteps: new Map(),
    hostCtx: { get: f.ctx.get.bind(f.ctx), on: f.ctx.on.bind(f.ctx), logger: { warn: vi.fn() } },
  })
  const { isWorkerToolForbidden } = await import('../src/worker-policy.ts')
  service.watchToolPolicy(f.agent, (names: string[]) => names.filter(name => isWorkerToolForbidden(name) !== undefined))
  for (const name of ['bash', 'third_party_tool', 'orchestrator_dispatch', 'ask_user_question', 'ralph', 'task_completed']) f.register(name)
  expect(f.names()).toEqual(['bash', 'task_completed', 'third_party_tool'])
  await service.resetInstalled('lead')
  expect(f.names()).toContain('orchestrator_dispatch')
})

it('RC1 Worker 已 claim 派发但尚未入轮时，Lead 和其他会话仍可并发推理', async () => {
  const f = await agentSurface()
  cleanup.push(f.dispose)
  const llmFiber = f.ctx.plugin(LlmRuntime)
  cleanup.push(() => llmFiber.dispose())
  const runtime = await new Promise<LlmRuntime>(resolve => {
    const injectFiber = f.ctx.inject(['llm'], ctx => resolve(ctx.llm))
    cleanup.push(() => injectFiber.dispose())
  })
  const finish = { type: 'finish', reason: { kind: 'stop' } } as const
  class TestModel extends LlmAdapter {
    async *stream() { yield finish }
  }
  runtime.registerAdapter(['test'], new TestModel())

  const workerId = 'worker' as SessionId
  Object.assign(f.agent.session, { id: workerId })
  Object.assign(f.agent.session.header, { agentPreset: WORKER_PRESET })
  const service = Object.assign(Object.create(OrchestratorService.prototype), {
    installed: new Map(), todoTimers: new Map(), pendingTodoSteps: new Map(),
    workerCatalog: new WorkerCatalog(), workerExecutions: new Map(), pendingScheduleCalls: new Map(),
    conversationByChild: () => ({ type: 'common', preset: WORKER_PRESET }),
    hostCtx: {
      agentPresets: { composedPreset: () => WORKER_PRESET, resolve: async (id: string) => ({ id }) },
      get: (name: string) => name === 'dshMasterInteraction' ? interactionFixture().core : f.ctx.get(name),
      on: f.ctx.on.bind(f.ctx), logger: { warn: vi.fn() },
    },
  })
  await service.configureWorker(f.agent)

  const tracker = service.workerExecutions.get(workerId)
  const message = createUserMessage({
    source: { kind: 'orchestrator', form: 'notice', summary: '任务' },
    content: [{ type: 'text', text: '执行任务' }],
  })
  const stream = async (sessionId?: SessionId) => {
    const chunks: StreamChunk[] = []
    for await (const chunk of runtime.stream({ provider: 'test', model: 'test', messages: [], sessionId })) {
      chunks.push(chunk)
    }
    return chunks
  }
  const claimed = Promise.withResolvers<void>()
  const enter = Promise.withResolvers<void>()
  const worker = (async () => {
    tracker.enqueue(message.id, 'task')
    service.onWorkerSessionEvent(workerId, { type: 'turn/start', data: { turn: 1 } })
    tracker.claim(message, 1, new Date().toISOString())
    claimed.resolve()
    await enter.promise
    service.onWorkerSessionEvent(workerId, { type: 'user/message', data: message })
    return stream(workerId)
  })()
  await claimed.promise
  try {
    await expect(stream(workerId)).rejects.toThrow('派发消息未进入当前 Worker 轮次')
    await expect(Promise.all([
      stream('session-lead' as SessionId),
      stream('another-worker' as SessionId),
      stream(),
    ])).resolves.toEqual([[finish], [finish], [finish]])
  } finally {
    enter.resolve()
    await expect(worker).resolves.toEqual([finish])
  }
})

it('恢复旧轮次后，手工请求清除已停用的专项提示词并保留其他运行时上下文', async () => {
  const f = await agentSurface()
  cleanup.push(f.dispose)
  const session = await f.createSession('worker')
  Object.assign(f.agent, { session })
  session.append('system/message', { turn: 1, step: 1, message: createSystemMessage('专用 persona') }, { surfaceOp: 'append' })
  const guidance = { name: 'orchestrator:managed-worker-tools', text: '旧专项工具提示词' }
  const workspace = { name: 'cwd', text: '保留的工作区上下文' }
  for (const sections of [[guidance], [workspace, guidance]]) {
    session.append('user/message', createUserMessage({
      source: { kind: 'runtime-context', form: 'snapshot', sections } as unknown as Parameters<typeof createUserMessage>[0]['source'],
      content: [{ type: 'text', text: sections.map(section => section.text).join('\n') }],
    }), { surfaceOp: 'append' })
  }
  installSkillHistoryPolicy(f.ctx, f.agent, undefined, off => cleanup.push(async () => { await off() }))
  const signal = AbortSignal.timeout(5000)
  await f.agent.ctx.waterfall('agent/pre-step', {
    agent: f.agent, turn: 2, step: 1, signal, messages: [], modelSelection: { provider: 'test', model: 'test' },
  }, async () => ({ kind: 'enter' as const, messages: [] }))
  const visible = session.deriveMessages()
  expect(visible.map(message => message.role)).toEqual(['system', 'user'])
  expect(JSON.stringify(visible)).toContain('保留的工作区上下文')
  expect(JSON.stringify(visible)).not.toContain('旧专项工具提示词')
})

it('RC1 只在 Lead 派发轮次开放专项工具，专用 Worker 沿用自身权限及可选待办', async () => {
  const f = await agentSurface(); cleanup.push(f.dispose)
  const { core } = interactionFixture()
  const yaml = `schemaVersion: 1
name: dsh-interaction-core
targets:
  worker:
    tools: [create_ui]
    skills: [genui]
    context: |-
      # 生成式 UI

      来自模块的提示
`
  let documents: ModuleDocument[] = []
  f.ctx.on('system-prompt/assemble', async (_assembly, { scope, toolStep }, next) => {
    const assembly = await next()
    if (scope !== f.agent || toolStep?.declarations.find(tool => tool.name === 'create_ui') !== core.createUi) return assembly
    return { ...assembly, contexts: [...assembly.contexts, { name: 'interaction:genui', text: '# 生成式 UI\n内置说明' }] }
  })
  for (const name of ['bash', 'read', 'write', 'skill', 'todo_write', 'schedule_create', 'subagent', 'ask_user_question', 'orchestrator_dispatch', 'render_ui', 'request_user_input', 'present']) f.register(name)
  const set = vi.fn(), select = vi.fn(), recompose = vi.fn()
  let binding = { type: 'common', preset: WORKER_PRESET }
  let composed = WORKER_PRESET
  let specialistOwnsSkills = false
  Object.assign(f.agent.session.header, { agentPreset: composed })
  const service = Object.create(OrchestratorService.prototype)
  Object.assign(service, {
    installed: new Map(), todoTimers: new Map(), pendingTodoSteps: new Map(),
    configRefs: { capabilityModules: { get: () => documents } },
    workerCatalog: new WorkerCatalog([{ type: 'test-design', preset: 'design-agent' }]),
    workerExecutions: new Map(), pendingScheduleCalls: new Map(),
    conversationByChild: () => binding,
    reportFromWorker: vi.fn(async () => ({ status: 'completed' })),
    hostCtx: {
      agentPresets: {
        composedPreset: () => composed, resolve: async (id: string) => ({ id }), select, recompose,
        serviceFor: () => composed === WORKER_PRESET || specialistOwnsSkills ? service.workerSkills() : undefined,
      },
      get: (name: string) => name === 'permissionPresets' ? { set } : name === 'dshMasterInteraction' ? core : f.ctx.get(name),
      on: f.ctx.on.bind(f.ctx), logger: { warn: vi.fn() },
    },
  })
  const recoveredDispatch = createUserMessage({ source: { kind: 'orchestrator', form: 'notice', summary: '旧任务' },
    content: [{ type: 'text', text: '重启前旧派发' }] })
  const userMessage = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '用户消息' }] })
  const recoveredInbox = [recoveredDispatch, userMessage]
  Object.assign(f.agent.inbox, {
    nextTurn: recoveredInbox,
    splice: (_target: string, index: number, count: number) => recoveredInbox.splice(index, count),
  })
  f.presetScope.ctx.provide('orchestrator', service)
  applyRuntime(f.presetScope.ctx.isolate('skills'))
  await service.configureWorker(f.agent)
  expect(recoveredInbox).toEqual([userMessage])
  expect(set).toHaveBeenCalledWith(f.agent.session, 'danger-full-access')
  expect(select).not.toHaveBeenCalled()

  const signal = AbortSignal.timeout(5000)
  const resolveTools = () => ToolStep.capture(f.ctx.tools, f.agent)
  const taskNames = (tools: Awaited<ReturnType<typeof resolveTools>>) =>
    tools.declarations.map(tool => tool.name).filter(name => name.startsWith('task_')).sort()
  async function workerContext(toolStep: Awaited<ReturnType<typeof resolveTools>>) {
    const context = { scope: f.agent, signal }
    return renderPrompt(await f.ctx.systemPrompt.assemble({ ...context, toolStep }))
  }
  function expectModuleGenui(context: string) {
    expect(context.match(/^# 生成式 UI/gm)).toHaveLength(1)
    expect(context).toContain('来自模块的提示')
    expect(context).not.toContain('内置说明')
  }
  const idleTools = await resolveTools()
  expect(idleTools.declarations.map(tool => tool.name).sort())
    .toEqual(['bash', 'create_ui', 'present', 'read', 'request_user_input', 'schedule_create', 'skill', 'subagent', 'todo_write', 'write'])
  expect(await workerContext(idleTools)).not.toContain('# 生成式 UI')
  expect(await workerContext(idleTools)).not.toContain('# 任务上报')
  documents = [{ yaml, enabled: ['worker'] }]
  expectModuleGenui(await workerContext(idleTools))
  const commonTracker = service.workerExecutions.get('lead')
  const managed = createUserMessage({ source: { kind: 'orchestrator', form: 'notice', summary: '任务' }, content: [{ type: 'text', text: '工作' }] })
  commonTracker.enqueue(managed.id, 'common-task')
  commonTracker.start(1)
  commonTracker.claim(managed, 1, new Date().toISOString())
  commonTracker.enter(managed.id)
  const commonTools = await resolveTools()
  expect(taskNames(commonTools)).toContain('task_todo')
  expect(commonTools.declarations.map(tool => tool.name)).toContain('request_user_input')
  expect(commonTools.declarations.map(tool => tool.name)).toContain('present')
  const managedContext = await workerContext(commonTools)
  expect(managedContext).toContain('通过 `task_completed` 交付制品时，不要再调用 `present`。')
  expect(managedContext).toContain('## 用户待办和日程')
  expect(managedContext).toContain('`task_todo` 只登记需要用户本人推进的事')
  expect(managedContext).toContain('自己的执行步骤用 `todo_write` 管理')
  expect(managedContext).toContain('原生日程 `schedule_create`')
  expect(managedContext).toContain('用户已完成的事项跳过')
  expectModuleGenui(managedContext)
  documents = [{ yaml, enabled: [] }]
  expect(await workerContext(commonTools)).not.toContain('# 生成式 UI')

  composed = 'design-agent'
  binding = { type: 'test-design', preset: composed }
  Object.assign(f.agent.session.header, { agentPreset: composed })
  await service.configureWorker(f.agent)
  expect(set).toHaveBeenCalledTimes(1)
  expect(f.names()).toEqual(expect.arrayContaining(['create_ui', 'skill']))
  const dedicatedTools = await resolveTools()
  expect(await workerContext(dedicatedTools)).not.toContain('# 生成式 UI')
  f.agent.ctx.systemPrompt.section({ name: 'test-design-persona', order: 0, text: '专用设计 persona' })
  const tracker = service.workerExecutions.get('lead')
  Object.assign(f.agent.session, {
    append: (type: string, data: object) => {
      service.onWorkerSessionEvent('lead', { type, data })
      return { seq: 1 }
    },
  })
  const execute = (toolStep: Awaited<ReturnType<typeof resolveTools>>, turn: number, id: string) => f.ctx.tools.execute({
    agent: f.agent as Agent, signal, toolStep, log: { turn, step: 1 },
    calls: [{ type: 'tool-call', id: id as ToolCallId, name: 'task_completed', arguments: '{"result":"完成"}' }],
  })
  const preStep = (turn: number, step: number, messages: Array<typeof userMessage> = []) => f.agent.ctx.waterfall('agent/pre-step', {
    agent: f.agent, messages, turn, step, signal, modelSelection: { provider: 'test', model: 'test' },
  }, async () => ({ kind: 'enter' as const, messages }))
  expect(await preStep(1, 2)).not.toHaveProperty('startsRequestSeries')
  const pending = createUserMessage({ source: { kind: 'orchestrator', form: 'notice', summary: '旧任务' }, content: [{ type: 'text', text: '旧派发' }] })
  const schedule = createUserMessage({ source: { kind: 'schedule' }, content: [{ type: 'text', text: '[SCHEDULE REMINDER]' }] } as any)
  const remove = vi.fn()
  Object.assign(f.agent.inbox, { remove })
  tracker.enqueue(pending.id, 'cancelled')
  tracker.invalidate(new Error('已改单'))
  expect(remove).toHaveBeenCalledWith(pending.id)
  expect(await preStep(1, 1, [pending, userMessage, schedule])).toMatchObject({ messages: [userMessage, schedule] })
  for (const [turn, message] of [
    [1, createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '手动追加' }] })],
    [2, createUserMessage({ source: { kind: 'schedule' }, content: [{ type: 'text', text: '[SCHEDULE REMINDER]\nschedule_id_json: "schedule-a"' }] } as any)],
  ] as const) {
    tracker.start(turn)
    tracker.claim(message, turn, new Date().toISOString())
    tracker.enter(message.id)
    const tools = await resolveTools()
    expect(taskNames(tools)).toEqual([])
    expect(tools.declarations.map(tool => tool.name)).toContain('present')
    expect(renderPrompt(await f.ctx.systemPrompt.assemble({ scope: f.agent, toolStep: tools }))).not.toContain('# 任务上报')
    expect((await execute(tools, turn, String(turn))).results[0].result.isError).toBe(true)
  }
  expect(service.reportFromWorker).not.toHaveBeenCalled()
  const message = createUserMessage({ source: { kind: 'orchestrator', form: 'notice', summary: '任务' }, content: [{ type: 'text', text: '设计' }] })
  tracker.enqueue(message.id, 'task')
  tracker.start(3)
  tracker.claim(message, 3, new Date().toISOString())
  const toolStep = await resolveTools()
  const assembly = await f.ctx.systemPrompt.assemble({ scope: f.agent, toolStep })
  expect(renderPrompt(assembly)).toContain('专用设计 persona')
  expect(assembly.tools.filter(tool => tool.name.startsWith('task_'))).toEqual([
    expect.objectContaining({ name: 'task_completed' }),
    expect.objectContaining({ name: 'task_failed' }),
    expect.objectContaining({ name: 'task_running' }),
  ])
  const guidance = renderPrompt(assembly)
  expect(guidance.match(/^# 任务上报$/gm)).toHaveLength(1)
  expect(guidance).toContain('任务是否结算，以你成功调用 `task_completed` 或 `task_failed` 为准')
  expect(guidance).toContain('最后单独提交终态')
  expect(guidance).toContain('- `task_running`。开工先报一次')
  expect(guidance).toContain('关键文件放在 `artifacts`，使用子工作区相对路径')
  expect(guidance).toContain('填入 `create_ui` 返回的 `uiRef`')
  expect(guidance).toContain('- `task_failed`。任务目标确实未达成时')
  expect(guidance).toContain('填写对应的 `reasonCode`')
  expect(guidance).not.toContain('## 用户待办和日程')
  expect(guidance).not.toContain('task_todo')
  expect(await preStep(3, 2)).not.toHaveProperty('startsRequestSeries')
  const beforeEntered = await execute(toolStep, 3, 'too-early')
  expect(beforeEntered.results[0].result.isError).toBe(true)
  tracker.enter(message.id)
  const result = await execute(toolStep, 3, 'report')
  expect(result.results[0].result).toMatchObject({ isError: false, concludesTurn: true })
  expect(service.reportFromWorker).toHaveBeenCalledWith('completed', { result: '完成' }, 'lead', tracker.active(), expect.objectContaining({ signal: expect.any(AbortSignal) }))
  tracker.finish(3)

  specialistOwnsSkills = true
  await service.configureWorker(f.agent)
  const specialist = service.workerExecutions.get('lead')
  specialist.enqueue(message.id, 'specialist-task')
  specialist.start(5)
  specialist.claim(message, 5, new Date().toISOString())
  const withoutGenui = await resolveTools()
  expect(withoutGenui.declarations.map(tool => tool.name)).not.toContain('create_ui')
  const guidanceWithoutGenui = await workerContext(withoutGenui)
  expect(guidanceWithoutGenui).toContain('`task_completed`')
  expect(guidanceWithoutGenui).not.toMatch(/create_ui|展示卡/)

  binding = { type: 'removed', preset: 'design-agent' }
  await expect(service.configureWorker(f.agent)).rejects.toThrow('Worker 类型不可用')
  const stream = f.agent.ctx.waterfall('llm/stream', {
    provider: 'test', model: 'test', messages: [], sessionId: f.agent.session.id,
  }, async function* () { yield { type: 'finish', reason: { kind: 'stop' } } as const })
  await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow('Worker 类型不可用')
  expect(recompose).not.toHaveBeenCalled()
})
