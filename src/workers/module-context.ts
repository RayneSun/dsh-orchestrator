import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { ModuleTarget } from './modules.ts'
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
  keep(ctx.systemPrompt.section({
    name: moduleContextName, order: 598, interpolate: false, text: '',
    retirement: '此前启用的能力模块说明已撤回。',
  }))
  keep(ctx.on('system-prompt/assemble', async (_assembly, { scope, signal, toolStep }, next) => {
    const assembly = await next()
    if (scope !== agent) return assembly
    const selected = targets()
    const names = new Set((toolStep?.declarations ?? ctx.tools.getAll(agent)).map(tool => tool.name))
    const needsSkills = listSkills || selected.some(target => target.context && target.skills.length)
    const snapshot = needsSkills && names.has('skill') && await registry()?.snapshot(skillLookup(host, agent, signal))
    const skills = snapshot ? snapshot.skills.filter(entry => entry.invocation.modelInvocable).map(entry => entry.name) : []
    const sections = selected.filter(target => target.context.trim() && target.tools.every(name => names.has(name))
      && target.skills.every(name => skills.includes(name))).map(target => target.context.trim())
    if (listSkills && skills.length) sections.unshift(`# 可用 Skill\n\n${skills.map(name => `- \`${name}\``).join('\n')}`)
    const text = [...new Set(sections)].join('\n\n')
    return { ...assembly, sections: assembly.sections.map(entry => entry.name === moduleContextName ? { ...entry, text } : entry) }
  }, { prepend: true }))
}
