import type { Agent } from '@deepseek-ai/dsh-agent'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import { moduleContextName } from './module-context.ts'
import { reportSection } from './tools.ts'
import { legacyMemoryContextName, memoryContextName } from '../memory/names.ts'

export const capabilitySection = 'orchestrator:worker-capabilities'
const roster = 'orchestrator:roster'
const ownedSections = new Set([PERSONA_PREFIX_SECTION, moduleContextName, reportSection, capabilitySection])
export const runtimeContexts = new Set(['working-directory:current', 'sandbox:policy', 'approval:policy', 'subagent:delegation', roster, memoryContextName])
export const legacyContexts = new Set([moduleContextName, reportSection, capabilitySection, 'interaction:genui', legacyMemoryContextName])

export function installPromptPolicy(agent: Agent, keep: (dispose: () => unknown) => void): void {
  // refreshContext evaluates runtime providers again after assembly. Shadow any
  // inherited providers not in this preset's runtime context policy.
  const shadowed = new Set<string>()
  keep(agent.ctx.on('system-prompt/assemble', async (_assembly, { scope }, next) => {
    const assembly = await next()
    if (scope !== agent) return assembly
    if (assembly.sections.some(section => section.complete && !ownedSections.has(section.name))) {
      throw new Error('当前预设的系统指令被其他完整人设覆盖')
    }
    for (const { name } of assembly.contexts) {
      if (runtimeContexts.has(name) || shadowed.has(name)) continue
      keep(agent.ctx.systemPrompt.context({ name, order: 0, text: '' }))
      shadowed.add(name)
    }
    return {
      ...assembly,
      sections: assembly.sections.filter(section => ownedSections.has(section.name)),
      contexts: assembly.contexts.filter(section => runtimeContexts.has(section.name)),
    }
  }, { prepend: true }))
}
