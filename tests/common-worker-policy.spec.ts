import { describe, it, expect, vi } from 'vitest'
import { createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { AgentToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { OrchestratorService } from '../src/service.ts'
import { apply as applyRuntime } from '../src/workers/preset-runtime.ts'
import { applyModuleEdit, moduleDraft, parseModuleDraft, toolsToCheck } from '../src/client/capability-module-config.ts'
import { createScope, scopeParentOf } from '@deepseek-ai/dsh-scope'
import { installStandardTools } from '../src/workers/standard-capabilities.ts'
import { LEAD_PRESET, WORKER_PRESET, WorkerCatalog } from '../src/workers/catalog.ts'
import { configuredModules, moduleYaml, parseModuleYaml, type WorkerModules } from '../src/workers/modules.ts'
import { interactionFixture } from './helpers/interaction.ts'
import { agentSurface } from './helpers/agent-surface.ts'

const module = {
  id: 'ppt-workflow', description: 'PPT 工作流', enabled: true,
  tools: ['create_ppt_project', 'session_ppt_tool', 'late_ppt_tool'], skills: ['dsh-ppt-workflow'],
}

describe('通用执行白名单', () => {
  it('默认关闭继承和 Agent 自有扩展，按模块保存启停工具、Skill 与提示词', async () => {
    const { core } = interactionFixture()
    const externalSkill = { ...core.genui, name: 'dsh-ppt-workflow', provider: 'ppt', content: '制作 PPT' }
    let sourcePresent = true
    const loadSkill = vi.fn(async () => sourcePresent ? externalSkill : undefined)
    let service: OrchestratorService
    const f = await agentSurface({
      orchestrator: {
        workerSkills: () => service.workerSkills(),
        admitsPresetTool: (role, tool) => service.admitsPresetTool(role, tool),
      },
      skills: {
        get: loadSkill,
        snapshot: async () => ({ skills: sourcePresent ? [externalSkill, { ...externalSkill, name: 'outside' }] : [], complete: true }),
      },
    })
    let modules: WorkerModules = {}
    service = Object.assign(Object.create(OrchestratorService.prototype), {
      workerCatalog: new WorkerCatalog(),
      configRefs: { workerModules: { get: () => modules } },
      installed: new Map(), todoTimers: new Map(), pendingTodoSteps: new Map(),
      conversationByChild: () => undefined,
      hostCtx: {
        on: f.ctx.on.bind(f.ctx), logger: { warn: vi.fn() },
        get: (name: string) => name === 'dshMasterInteraction' ? core : f.ctx.get(name),
        agentPresets: { composedPreset: () => WORKER_PRESET, serviceFor: () => service.workerSkills() },
      },
    })
    applyRuntime(f.presetScope.ctx.isolate('skills'))
    const describe = () => f.ctx.systemPrompt.assemble({ scope: f.agent })
    const names = async () => (await describe()).tools.map(tool => tool.name)
    const call = (name: string, toolStep?: ToolStep) => f.ctx.tools.execute({
      agent: f.agent, signal: AbortSignal.timeout(5000), toolStep,
      calls: [{ type: 'tool-call', id: name as ToolCallId, name, arguments: '{}' }],
    })
    try {
      f.register('read', f.presetScope.ctx)
      f.register('create_ppt_project')
      f.register('session_ppt_tool', f.agent.ctx)
      f.register('task_completed', f.agent.ctx)
      f.ctx.systemPrompt.context({ name: 'external:instructions', order: 3, required: true, text: '不应展示' })
      f.ctx.systemPrompt.context({ name: 'working-directory:current', order: 1, required: true, text: '/tmp' })
      await service['configureAgent'](f.agent)
      await vi.waitFor(async () => expect(await names()).toEqual(['create_ui', 'read', 'request_user_input']))
      const assembly = await describe()
      expect(f.ctx.systemPrompt.refreshContext(assembly, { scope: f.agent }).contexts
        .filter(context => context.text).map(context => context.name)).toEqual(['working-directory:current'])
      expect((await call('session_ppt_tool')).results[0].result.isError).toBe(true)
      expect((await call('task_completed')).results[0].result.isError).toBe(true)
      const skills = service.workerSkills()
      expect((await skills.list()).map(skill => skill.name)).toEqual(['genui'])
      expect(await skills.get(externalSkill.name)).toBeUndefined()
      expect(loadSkill).not.toHaveBeenCalled()

      const removeSkillTool = f.register('skill', f.presetScope.ctx)
      const signal = AbortSignal.timeout(5000)
      const toolStep = ToolStep.capture(f.ctx.tools, f.agent)
      const genui = await f.ctx.systemPrompt.assemble({ scope: f.agent, signal, toolStep })
      expect(f.ctx.systemPrompt.refreshContext(genui, { scope: f.agent, signal }).contexts
        .some(context => context.text.includes('# 生成式 UI'))).toBe(false)
      removeSkillTool()

      modules = { [module.id]: module, second: { ...module, tools: ['create_ppt_project'], skills: [] } }
      f.ctx.emit('loader/volatile-update', [['workerModules']])
      const unregisterLate = f.register('late_ppt_tool', f.presetScope.ctx)
      expect(await names()).toEqual(['create_ppt_project', 'create_ui', 'late_ppt_tool', 'read', 'request_user_input', 'session_ppt_tool'])
      expect(await skills.get(externalSkill.name)).toBe(externalSkill)
      expect(await skills.get('genui')).toMatchObject({ content: core.genui.content, provider: '@cmjt/dsh-interaction-core' })
      expect((await call('session_ppt_tool')).results[0].result.isError).toBe(false)

      const session = await f.createSession(f.agent.session.id)
      Object.assign(f.agent, { session })
      f.register('skill', f.presetScope.ctx)
      const modelSelection = { provider: 'test', model: 'test' }
      const step = async (turn: number) => {
        const decision = await f.agent.ctx.waterfall('agent/pre-step', {
          agent: f.agent, turn, step: 1, signal, messages: [], modelSelection,
        }, async () => ({ kind: 'enter' as const, messages: [] }))
        session.append('step/start', { turn, step: 1 })
        await Promise.resolve()
        return decision
      }
      const prior = { name: 'interaction:genui', text: '旧的内置 GenUI 说明' }
      session.append('user/message', createUserMessage({
        source: { kind: 'runtime-context', form: 'snapshot', sections: [prior] } as unknown as
          Parameters<typeof createUserMessage>[0]['source'],
        content: [{ type: 'text', text: prior.text }],
      }), { surfaceOp: 'append' })
      await step(1)
      expect(JSON.stringify(session.deriveMessages())).not.toContain(prior.text)
      session.append('user/message', createUserMessage({
        source: { kind: 'skill-invocation', name: externalSkill.name, form: 'instructions' } as unknown as
          Parameters<typeof createUserMessage>[0]['source'],
        content: [{ type: 'text', text: externalSkill.content }],
      }), { surfaceOp: 'append' })
      sourcePresent = false
      expect(await step(2)).toHaveProperty('startsRequestSeries', true)
      expect(JSON.stringify(session.deriveMessages())).not.toContain(externalSkill.content)
      expect(await skills.get(externalSkill.name)).toBeUndefined()

      const previous = ToolStep.capture(f.ctx.tools, f.agent)
      unregisterLate()

      modules = { ...modules, [module.id]: { ...module, enabled: false } }
      f.ctx.emit('loader/volatile-update', [['workerModules']])
      expect(await names()).toEqual(['create_ppt_project', 'create_ui', 'read', 'request_user_input', 'skill'])
      expect((await call('session_ppt_tool', previous)).results[0].result.isError).toBe(true)
      expect(await skills.get(externalSkill.name)).toBeUndefined()
    } finally {
      await service['resetInstalled'](String(f.agent.session.id))
      await f.dispose()
    }
  })

  it('按插件名称导入一份 YAML，保存配套开关并拒绝重复模块和专项工具', () => {
    const { id, ...fields } = module
    const legacy = { [id]: fields }
    const saved = configuredModules(undefined, legacy)
    expect(saved[0].enabled).toEqual(['worker'])
    const [previous] = saved
    const row = moduleDraft(previous)
    const next = parseModuleDraft(row)
    const documents = applyModuleEdit({ workerModules: legacy }, { previous, next })
    expect(configuredModules(documents)).toEqual(saved)
    expect(row.name).toBe(id)
    expect(() => parseModuleDraft({ ...row, targets: { worker: { tools: 'task_todo', skills: '', context: '' } } })).toThrow()
    expect(() => applyModuleEdit({ capabilityModules: documents }, { next })).toThrow('模块名称重复')
    expect(() => OrchestratorService.Config({ workerModules: { [id]: { ...fields, tools: ['orchestrator_dispatch'] } } })).toThrow()
    expect(() => configuredModules([{ yaml: 'name: nope', enabled: [] }])).toThrow()
    expect(OrchestratorService.Config({}).capabilityModules.get()).toBeUndefined()
    expect(OrchestratorService.Config({ capabilityModules: [] }).capabilityModules.get()).toEqual([])
    const definition = parseModuleYaml(`schemaVersion: 1
name: '@example/memory'
targets:
  lead:
    tools: [memory_read, memory_read]
    context: |-
      # 查询
      保留字面内容 {{role}}。
  worker:
    skills: [memory-writing]
`)
    expect(definition.targets.lead?.tools).toEqual(['memory_read'])
    expect(parseModuleYaml(moduleYaml(definition))).toEqual(definition)
    expect(() => parseModuleYaml(moduleYaml(definition) + 'enabled: true\n')).toThrow()
    expect(() => parseModuleYaml(moduleYaml(definition) + '---\nname: other\n')).toThrow()
  })

  it('按通用和标准预设检查工具，排除依赖其他会话和预设准入的工具', async () => {
    const f = await agentSurface()
    const key = {}
    const standard = createScope(f.ctx, key)
    try {
      f.register('preset_tool', f.presetScope.ctx)
      f.register('global_tool')
      f.register('session_only_tool', f.agent.ctx)
      f.register('standard_tool', standard.ctx)
      const portable = f.ctx.tools.get('standard_tool', key)!
      const conditional = new AgentToolRegistry()
      conditional.register({ ...portable, name: 'standard_conditional' })
      standard.ctx.tools.include(conditional)
      const dispose = vi.fn(async () => {})
      const acquireScope = vi.fn(async (id: string) => ({
        key: id === 'standard' ? key : scopeParentOf(f.agent), [Symbol.asyncDispose]: dispose,
      }))
      const service: OrchestratorService = Object.assign(Object.create(OrchestratorService.prototype), {
        ready: Promise.resolve(),
        hostCtx: { get: () => f.ctx.tools, agentPresets: { acquireScope } },
      })
      expect(await service.checkWorkerTools({ tools: [
        'preset_tool', 'global_tool', 'create_ui', 'request_user_input', 'session_only_tool', 'standard_tool', 'standard_conditional', 'missing', 'missing',
      ] })).toEqual({ missing: ['session_only_tool', 'standard_conditional', 'missing'] })
      expect(acquireScope.mock.calls).toEqual([[WORKER_PRESET], ['standard']])
      expect(dispose).toHaveBeenCalledTimes(2)
      await expect(service.checkWorkerTools({ tools: ['task_completed'] })).rejects.toThrow()
      expect(await service.checkWorkerTools({ tools: [] })).toEqual({ missing: [] })
      expect(acquireScope).toHaveBeenCalledTimes(2)
      f.register('glob', f.presetScope.ctx)
      f.register('read', standard.ctx)
      expect(await service.checkWorkerTools({
        target: 'lead', tools: ['glob', 'read', 'request_user_input', 'preset_tool', 'standard_tool'],
      })).toEqual({ missing: ['read', 'preset_tool'] })
      expect(acquireScope.mock.calls.slice(2)).toEqual([[LEAD_PRESET], ['standard']])
    } finally { await standard.dispose(); await f.dispose() }
  })

  it('按白名单借用标准工具，在来源撤回时拒绝已经准备的调用', async () => {
    const key = {}
    const disposeSource = vi.fn(async () => {})
    const f = await agentSurface({ agentPresets: { acquireScope: async () => ({ key, [Symbol.asyncDispose]: disposeSource }) } })
    const standard = createScope(f.ctx, key)
    const cleanup: Array<() => unknown> = []
    const signal = AbortSignal.timeout(5000)
    try {
      const unregister = f.register('standard_tool', standard.ctx)
      f.register('unlisted', standard.ctx)
      let allowed = new Set(['standard_tool'])
      await installStandardTools(f.ctx, f.agent, () => allowed, dispose => cleanup.push(dispose))
      expect(f.names()).toEqual(['standard_tool'])
      expect(disposeSource).toHaveBeenCalled()
      const toolStep = ToolStep.capture(f.ctx.tools, f.agent)
      const call = () => f.ctx.tools.execute({ agent: f.agent, signal, toolStep,
        calls: [{ type: 'tool-call', id: 'standard-call' as ToolCallId, name: 'standard_tool', arguments: '{}' }],
      })
      expect((await call()).results[0].result.isError).toBe(false)
      unregister()
      expect((await call()).results[0].result.isError).toBe(true)
      f.register('standard_tool', standard.ctx)
      await vi.waitFor(() => expect(f.names()).toEqual(['standard_tool']))
      allowed = new Set()
      f.ctx.emit('loader/volatile-update', [['workerModules']])
      expect(f.names()).toEqual([])
      expect(f.ctx.tools.get('standard_tool', key)).toBeDefined()
      allowed = new Set(['standard_tool'])
      f.ctx.emit('loader/volatile-update', [['workerModules']])
      expect(f.names()).toEqual(['standard_tool'])
    } finally {
      for (const dispose of cleanup) await dispose()
      await standard.dispose()
      await f.dispose()
    }
  })

  it('保存按角色检查新启用和新增的工具', () => {
    const { id, ...fields } = module
    const [previous] = configuredModules(undefined, { [id]: fields })
    const draft = moduleDraft(previous)
    draft.targets.lead = { tools: 'read_memory', skills: '', context: '' }
    draft.targets.worker!.tools += '\nimage_generate'
    draft.enabled = [...draft.enabled, 'lead']
    const edit = { previous, next: parseModuleDraft(draft) }
    expect(toolsToCheck(edit, 'lead')).toEqual(['read_memory'])
    expect(toolsToCheck(edit, 'worker')).toEqual(['image_generate'])
    draft.targets.lead.tools += '\nskill'
    expect(toolsToCheck({ previous, next: parseModuleDraft(draft) }, 'lead')).toEqual(['read_memory', 'skill'])
    draft.targets.lead.skills = 'memory-reading'
    expect(toolsToCheck({ previous, next: parseModuleDraft(draft) }, 'lead')).toEqual(['read_memory'])
    draft.enabled = []
    expect(toolsToCheck({ previous, next: parseModuleDraft(draft) }, 'worker')).toEqual([])
  })
})
