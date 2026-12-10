import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { InteractionCore } from '../interaction.ts'
import { retireRuntimeGuidance } from './runtime-guidance.ts'
import type { SkillRegistry } from './skills.ts'
import { isWorkerReportTool } from './tools.ts'

export function registerGenuiGuidance(
  agent: Agent,
  core: InteractionCore,
  skills: () => SkillRegistry | undefined,
  keep: (dispose: () => unknown) => void,
  localSkill?: ToolDefinition,
): void {
  const context = core.genuiContext
  if (!context) return
  const { ctx } = agent
  const currentByTurn = new WeakMap<AbortSignal, string>()
  keep(ctx.systemPrompt.context({
    name: context.name,
    order: 599,
    required: true,
    interpolate: false,
    text: ({ signal }) => signal ? currentByTurn.get(signal) ?? '' : '',
  }))

  keep(ctx.on('system-prompt/assemble', async (_assembly, { scope, signal, toolSet }, next) => {
    const assembly = await next()
    if (scope !== agent || !toolSet) return assembly
    const skill = ctx.tools.get('skill', agent, toolSet)
    let text = ''
    if (skill && ctx.tools.get(core.createUi.name, agent, toolSet) === core.createUi) {
      const enabled = skill === localSkill || (await skills()?.snapshot?.({ scope: agent, cwd: agent.session.header.cwd, signal }))
        ?.skills.some(entry => entry.name === core.genui.name && entry.invocation.modelInvocable)
      if (enabled) {
        const managed = isWorkerReportTool(ctx.tools.get('task_completed', agent, toolSet))
        text = managed
          ? context.text.replace(/\n\n创建成功后，[\s\S]*$/, '')
            + '\n\n用 `task_completed` 交付结果。将 `create_ui` 返回的 `uiRef` 填入同名字段，`result` 只写正文。'
          : context.text
      }
    }
    if (signal) currentByTurn.set(signal, text)
    return {
      ...assembly,
      contexts: assembly.contexts.map(entry => entry.name === context.name ? { ...entry, text } : entry),
    }
  }, { prepend: true }))

  let previous: string | undefined
  keep(ctx.on('agent/pre-step', async ({ agent: owner, turn, step, signal }, next) => {
    const decision = await next()
    if (owner !== agent || decision.kind !== 'enter') return decision
    const current = currentByTurn.get(signal) ?? ''
    if (previous === current) return decision
    retireRuntimeGuidance(agent.session, turn, step, context.name, current)
    previous = current
    return { ...decision, startsRequestSeries: true }
  }))
}
