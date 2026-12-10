import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { apply as persona } from '@deepseek-ai/dsh-persona'
import { Session, type SessionId } from '@deepseek-ai/dsh-session'
import { renderContextSections } from '@deepseek-ai/dsh-system-prompt'
import { expect, it } from 'vitest'
import { registerGenuiGuidance } from '../src/workers/genui-guidance.ts'
import { agentSurface } from './helpers/agent-surface.ts'
import { interactionFixture } from './helpers/interaction.ts'

it('两项 GenUI 能力可用时注入 Core 一级标题，能力撤销后清除历史提示', async () => {
  const f = await agentSurface()
  const { core } = interactionFixture()
  const session = Session.create('worker' as SessionId)
  Object.assign(f.agent, { session })
  const disposers: Array<() => unknown> = []
  let hasSkill = true
  let canCreate = true
  try {
    persona(f.presetScope.ctx, { prefix: '完整 Worker 提示词', complete: true, includeRuntimeContext: false } as any)
    f.register('skill', f.presetScope.ctx)
    disposers.push(f.agent.ctx.tools.register(core.createUi, { when: () => canCreate }))
    registerGenuiGuidance(f.agent, core, () => ({
      async snapshot() {
        return { complete: true, skills: hasSkill ? [{ ...core.genui, provider: 'dsh-interaction-core' }] : [] }
      },
      async get() { return undefined },
    }), dispose => disposers.push(dispose))

    const modelSelection = { provider: 'test', model: 'test' }
    async function admit(turn: number) {
      const signal = AbortSignal.timeout(5000)
      const toolSet = await f.ctx.tools.resolve({ agent: f.agent, signal, modelSelection })
      try {
        const context = { scope: f.agent, signal }
        const assembled = await f.ctx.systemPrompt.assemble({ ...context, toolSet })
        const decision = await f.agent.ctx.waterfall('agent/pre-step', {
          agent: f.agent, turn, step: 1, signal, messages: [], modelSelection,
        }, async () => ({ kind: 'enter' as const, messages: [] }))
        const sections = renderContextSections(f.ctx.systemPrompt.refreshContext(assembled, context))
        return { sections, decision }
      } finally { toolSet.dispose() }
    }

    const active = await admit(1)
    expect(active.sections).toEqual([core.genuiContext])
    session.append('user/message', createUserMessage({
      source: { kind: 'runtime-context', form: 'snapshot', sections: [...active.sections, { name: 'cwd', text: '当前目录' }] } as unknown as
        Parameters<typeof createUserMessage>[0]['source'],
      content: [{ type: 'text', text: core.genuiContext!.text + '\n\n当前目录' }],
    }), { surfaceOp: 'append' })

    hasSkill = false
    const disabled = await admit(2)
    expect(disabled.sections).toEqual([])
    expect(disabled.decision).toHaveProperty('startsRequestSeries', true)
    expect(JSON.stringify(session.deriveMessages())).toContain('当前目录')
    expect(JSON.stringify(session.deriveMessages())).not.toContain('# 生成式 UI')

    hasSkill = true
    canCreate = false
    expect((await admit(3)).sections).toEqual([])
    canCreate = true
    expect((await admit(4)).sections).toEqual([core.genuiContext])
  } finally {
    await Promise.all(disposers.reverse().map(dispose => dispose()))
    await f.dispose()
  }
})
