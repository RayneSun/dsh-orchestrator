import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { apply as persona } from '@deepseek-ai/dsh-persona'
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { createMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { OrchestratorService } from '../src/service.ts'
import { leadToolAllowList } from '../src/lead-policy.ts'
import { LEAD_PRESET, WORKER_PRESET, WorkerCatalog } from '../src/workers/catalog.ts'
import { moduleContextName } from '../src/workers/module-context.ts'
import { discoverBundleModules } from '../src/workers/bundle-modules.ts'
import { parseModuleYaml, type ModuleDocument } from '../src/workers/modules.ts'
import { apply as applyPresetRuntime } from '../src/workers/preset-runtime.ts'
import { agentSurface } from './helpers/agent-surface.ts'
import { interactionFixture } from './helpers/interaction.ts'

it('从启动和重载后的 bundle 清单发现模块，跳过非选定插件及无效声明', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsho-bundle-module-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsho-bundle-outside-'))
  const warn = vi.fn()
  const yaml = (name: string) => `schemaVersion: 1\nname: "${name}"\ntargets: { worker: {} }\n`
  const packages = {
    packageOf(name: string) {
      return { name, dir: directory, manifest: { dsh: { orchestrator: { module: `./${name}.yml` } } } }
    },
  }
  const bundle = (name: string, enabled = true) => ({ name, enabled, availability: 'profile' })
  const host = {
    get: (name: string) => ({
      profileContext: { dir: directory, startedBundles: ['ppt', 'invalid', 'outside', 'ppt'] },
      pluginPackages: packages,
      pluginManager: { listBundles: async () => [bundle('ppt', false), bundle('core'), { ...bundle('invalid'), error: { code: 'incompatible-version' } }] },
    })[name],
    logger: { warn },
  } as unknown as Context
  try {
    await Promise.all([
      writeFile(join(directory, 'ppt.yml'), yaml('ppt')),
      writeFile(join(directory, 'core.yml'), yaml('core')),
      writeFile(join(directory, 'invalid.yml'), yaml('wrong-name')),
      writeFile(join(outside, 'module.yml'), yaml('outside')),
    ])
    await symlink(join(outside, 'module.yml'), join(directory, 'outside.yml'))
    expect((await discoverBundleModules(host)).map(module => module.name)).toEqual(['ppt'])
    expect(warn).toHaveBeenCalledTimes(2)
    expect((await discoverBundleModules(host, true)).map(module => module.name)).toEqual(['core'])
  } finally {
    await Promise.all([rm(directory, { recursive: true, force: true }), rm(outside, { recursive: true, force: true })])
  }
})

it('随包模块默认按预设装配，关闭配套或停用来源后撤回工具、Skill 和提示词', async () => {
  const f = await agentSurface()
  const { core } = interactionFixture()
  const standard = {}
  const standardScope = createScope(f.ctx, standard)
  const workerPreset = {}
  const workerPresetScope = createScope(f.ctx, workerPreset)
  const leadSession = await f.createSession('lead')
  Object.assign(f.agent, { session: leadSession })
  const worker = { options: {}, session: await f.createSession('worker') } as unknown as Agent
  const workerScope = createScope(f.ctx, worker, { parent: workerPreset })
  Object.assign(worker, { ctx: workerScope.ctx })
  const read = { ...core.genui, name: 'memory-reading', provider: 'memory', description: ' 检索\n已有记录 <关键词> & 标签 ', content: '读记忆' }
  const write = { ...core.genui, name: 'memory-writing', provider: 'memory', description: '写入记录', content: '写记忆' }
  const yaml = `schemaVersion: 1
name: '@example/memory'
targets:
  lead:
    tools: [memory_search]
    skills: [memory-reading]
    context: '# 主控查询 {{literal}}'
  worker:
    tools: [memory_search, memory_write]
    skills: [memory-writing]
    context: '# 执行写入'
`
  const bundled = [parseModuleYaml(yaml)]
  let documents: ModuleDocument[] = []
  let leadPreset = LEAD_PRESET
  const availableSkills = ({ scope }: { scope?: unknown } = {}) => scope === standard ? [read, write] : []
  const service: OrchestratorService = Object.assign(Object.create(OrchestratorService.prototype), {
    installed: new Map(), todoTimers: new Map(), pendingTodoSteps: new Map(),
    ready: Promise.resolve(), workerCatalog: new WorkerCatalog(),
    bundledModules: bundled,
    configRefs: { capabilityModules: { get: () => documents } },
    conversations: () => new Map(), conversationByChild: () => undefined,
    hostCtx: {
      get: (name: string) => {
        if (name === 'dshMasterInteraction') return core
        if (name === 'skills') return {
          snapshot: async (options: { scope?: unknown }) => ({ skills: availableSkills(options), complete: true }),
          get: async (id: string, options: { scope?: unknown }) => availableSkills(options).find(skill => skill.name === id),
        }
        return f.ctx.get(name)
      },
      on: f.ctx.on.bind(f.ctx), logger: { warn: () => {} },
      agentPresets: {
        composedPreset: (ctx: Agent['ctx']) => ctx === f.agent.ctx ? leadPreset : WORKER_PRESET,
        list: async () => [{ id: WORKER_PRESET }],
        acquireScope: async (id: string) => ({
          key: id === 'standard' ? standard : id === LEAD_PRESET ? scopeOf(f.presetScope.ctx) : workerPreset,
          [Symbol.asyncDispose]: async () => {},
        }),
        serviceFor: (agent: Agent) => agent === worker ? service.workerSkills()
          : leadPreset === LEAD_PRESET ? service.leadSkills() : undefined,
      },
    },
  })
  for (const tool of leadToolAllowList()) f.register(tool, f.presetScope.ctx)
  f.presetScope.ctx.provide('orchestrator', service)
  applyPresetRuntime(f.presetScope.ctx.isolate('skills'), { role: 'lead' })
  for (const name of ['memory_search', 'memory_write', 'unlisted', 'skill']) f.register(name, standardScope.ctx)
  f.register('skill', workerPresetScope.ctx)
  for (const scope of [f.presetScope, workerPresetScope]) {
    persona(scope.ctx, { prefix: '完整预设', includeRuntimeContext: false } as any)
  }
  const step = async (agent: Agent, turn: number) => {
    const signal = AbortSignal.timeout(5000)
    const modelSelection = { provider: 'test', model: 'test' }
    const toolStep = ToolStep.capture(f.ctx.tools, agent)
      {
      const context = { scope: agent, signal }
      const assembly = await f.ctx.systemPrompt.assemble({ ...context, toolStep })
      await agent.ctx.waterfall('agent/pre-step', { agent, turn, step: 1, signal, messages: [], modelSelection },
        async () => ({ kind: 'enter' as const, messages: [] }))
      agent.session.append('step/start', { turn, step: 1 })
      await Promise.resolve()
      return {
        sections: assembly.sections.filter(section => section.text),
        tools: assembly.tools.map(tool => tool.name),
      }
    }
  }
  async function call(agent: Agent, name: string) {
    const signal = AbortSignal.timeout(5000)
    const toolStep = ToolStep.capture(f.ctx.tools, agent)
    {
      return await f.ctx.tools.execute({ agent, signal, toolStep,
        calls: [{ type: 'tool-call', id: name as ToolCallId, name, arguments: '{}' }],
      })
    }
  }
  try {
    expect(await service.checkWorkerTools({ target: 'lead', tools: ['skill'] })).toEqual({ missing: ['skill'] })
    f.register('skill', f.presetScope.ctx)
    await service['configureAgent'](f.agent)
    await service['configureAgent'](worker)
    for (const body of ['- `旧目录.正式`', '<available_skills>\n旧目录.候选\n</available_skills>']) {
      leadSession.append('system/message', {
        turn: 1, step: 1,
        message: createMessage({
          role: 'system', content: [{ type: 'text', text: `# 可用 Skill\n\n${body}` }],
          source: { kind: 'system-prompt', sections: [{ name: moduleContextName, order: 598, state: 'active', contentIndex: 0 }] },
        }),
      }, { surfaceOp: 'append' })
    }
    expect(await service.capabilityCatalog({})).toMatchObject({
      tools: ['memory_search', 'memory_write', 'skill', 'unlisted'], skills: ['memory-reading', 'memory-writing'], modules: bundled,
    })
    expect(await service.checkWorkerTools({ target: 'lead', tools: ['skill'] })).toEqual({ missing: [] })
    const lead = await step(f.agent, 1)
    const execution = await step(worker, 1)
    expect(JSON.stringify(leadSession.deriveMessages())).not.toContain('旧目录')
    expect(lead.tools).toContain('memory_search')
    expect(lead.tools).not.toContain('memory_write')
    expect(execution.tools).toEqual(expect.arrayContaining(['memory_search', 'memory_write']))
    expect(lead.tools).toContain('skill')
    expect(lead.sections.find(section => section.name === moduleContextName)?.text).toBe('# 主控查询 {{literal}}')
    expect(execution.sections.find(section => section.name === moduleContextName)?.text).toBe('# 执行写入')
    expect((await call(f.agent, 'memory_search')).results[0].result.isError).toBe(false)
    expect((await call(worker, 'memory_write')).results[0].result.isError).toBe(false)
    expect((await service.leadSkills().snapshot()).skills.map(skill => skill.name)).toEqual(['memory-reading'])
    expect(await service.leadSkills().get('memory-reading')).toMatchObject({ content: '读记忆' })
    expect(await service.leadSkills().get('memory-writing')).toBeUndefined()
    expect(await service.workerSkills().get('memory-writing')).toMatchObject({ content: '写记忆' })
    expect(await service.workerSkills().get('memory-reading')).toBeUndefined()

    function saveLeadContext() {
      leadSession.append('user/message', createUserMessage({
        source: { kind: 'runtime-context', form: 'snapshot', sections: lead.sections } as unknown as Parameters<typeof createUserMessage>[0]['source'],
        content: [{ type: 'text', text: lead.sections.map(section => section.text).join('\n\n') }],
      }), { surfaceOp: 'append' })
    }
    saveLeadContext()
    documents = [{ yaml, enabled: ['worker'], source: 'bundle' }]
    f.ctx.emit('loader/volatile-update', [['capabilityModules']])
    const off = await step(f.agent, 2)
    expect(off.tools).not.toContain('memory_search')
    expect(off.tools).not.toContain('skill')
    expect(f.ctx.tools.get('skill', standard)).toBeDefined()
    expect(await service.checkWorkerTools({ target: 'lead', tools: ['skill'] })).toEqual({ missing: ['skill'] })
    expect(off.sections.some(section => section.name === moduleContextName)).toBe(false)
    expect((await step(worker, 2)).sections.find(section => section.name === moduleContextName)?.text).toBe('# 执行写入')
    expect(f.ctx.tools.get('memory_search', standard)).toBeDefined()

    service['bundledModules'] = []
    f.ctx.emit('orchestrator/bundle-modules-changed')
    const inactive = await step(worker, 3)
    expect(inactive.tools).not.toContain('memory_write')
    expect(inactive.sections.some(section => section.name === moduleContextName)).toBe(false)
    expect(await service.workerSkills().get('memory-writing')).toBeUndefined()
    expect(documents[0].enabled).toEqual(['worker'])

    service['bundledModules'] = bundled
    f.ctx.emit('orchestrator/bundle-modules-changed')
    await expect.poll(async () => (await step(worker, 4)).tools).toContain('memory_write')
    expect((await step(f.agent, 3)).tools).not.toContain('memory_search')

    documents = []
    f.ctx.emit('loader/volatile-update', [['capabilityModules']])
    await expect.poll(async () => (await step(f.agent, 4)).tools).toContain('memory_search')

    saveLeadContext()
    leadPreset = 'standard'
    await service['configureAgent'](f.agent)
    await step(f.agent, 5)
    expect(JSON.stringify(leadSession.deriveMessages())).not.toContain('主控查询')
  } finally {
    await service['resetInstalled'](String(worker.session.id))
    await service['resetInstalled'](String(f.agent.session.id))
    await workerScope.dispose()
    await workerPresetScope.dispose()
    await standardScope.dispose()
    await f.dispose()
  }
})
