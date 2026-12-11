import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { ModuleTarget } from './modules.ts'
import { watchRuntimeGuidance } from './runtime-guidance.ts'
import type { SkillRegistry } from './skills.ts'

export const moduleContextName = 'orchestrator:capability-modules'

type Keep = (dispose: () => unknown) => void

export function skillLookup(host: Context, agent: Agent, signal?: AbortSignal) {
  const directory = host.get('workingDirectory') as { get(session: Agent['session']): string } | undefined
  return { scope: agent, cwd: directory?.get(agent.session) ?? agent.session.header.cwd, signal }
}

export function registerModuleContext(host: Context, agent: Agent, targets: () => ModuleTarget[],
  registry: () => SkillRegistry | undefined, keep: Keep, listSkills = false): void {
  const { ctx } = agent
  const byTurn = new WeakMap<AbortSignal, string>()
  keep(ctx.systemPrompt.context({
    name: moduleContextName, order: 598, required: true, interpolate: false,
    text: ({ signal }) => signal ? byTurn.get(signal) ?? '' : '',
  }))
  keep(ctx.on('system-prompt/assemble', async (_assembly, { scope, signal, toolSet }, next) => {
    const assembly = await next()
    if (scope !== agent || !toolSet) return assembly
    const selected = targets()
    const hasTool = (name: string) => !!ctx.tools.get(name, agent, toolSet)
    const needsSkills = listSkills || selected.some(target => target.context && target.skills.length)
    const snapshot = needsSkills && hasTool('skill') && await registry()?.snapshot(skillLookup(host, agent, signal))
    const skills = snapshot ? snapshot.skills.filter(entry => entry.invocation.modelInvocable).map(entry => entry.name) : []
    const sections = selected.filter(target => target.context.trim() && target.tools.every(hasTool)
      && target.skills.every(name => skills.includes(name))).map(target => target.context.trim())
    if (listSkills && skills.length) sections.unshift(`# 可用 Skill\n\n${skills.map(name => `- \`${name}\``).join('\n')}`)
    const text = sections.join('\n\n')
    if (signal) byTurn.set(signal, text)
    return { ...assembly, contexts: assembly.contexts.map(entry => entry.name === moduleContextName ? { ...entry, text } : entry) }
  }, { prepend: true }))
  watchRuntimeGuidance(agent, moduleContextName, signal => byTurn.get(signal) ?? '', keep)
}
