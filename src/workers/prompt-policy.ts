import type { Agent } from '@deepseek-ai/dsh-agent'
import { createSystemMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { joinContextSections, PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import { moduleContextName } from './module-context.ts'
import { reportSection } from './tools.ts'

export const capabilitySection = 'orchestrator:worker-capabilities'
const roster = 'orchestrator:roster'
const ownedSections = new Set([PERSONA_PREFIX_SECTION, moduleContextName, reportSection, capabilitySection])
const runtimeContexts = new Set(['working-directory:current', 'sandbox:policy', 'approval:policy', 'subagent:delegation', roster])
const legacySections = new Set([moduleContextName, reportSection, capabilitySection, 'interaction:genui'])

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

/** Old hints were user-context snapshots. Upgrade those nodes once per mount. */
export function cleanLegacyGuidance(agent: Agent) {
  let scanned = false
  return agent.ctx.on('agent/pre-step', async ({ agent: owner, turn, step }, next) => {
    const decision = await next()
    if (owner !== agent || scanned || decision.kind !== 'enter') return decision
    let changed = false
    for (const seq of [...agent.session.surface.nodes]) {
      const event = agent.session.eventAt(seq)
      if (event?.type !== 'user/message') continue
      const source = event.data.source as { kind: string } & ContextFormed
      if (source.kind !== 'runtime-context' || source.form !== 'snapshot') continue
      const sections = source.sections.filter(section => !legacySections.has(section.name))
      if (sections.length === source.sections.length) continue
      const intent = {
        surfaceOp: { op: 'replace' as const, startSeq: seq, endSeq: seq },
        sourceEventSeqs: [seq],
      }
      if (sections.length) agent.session.append('user/message', {
        ...event.data,
        source: { ...event.data.source, sections } as typeof event.data.source,
        content: [{ type: 'text', text: joinContextSections(sections) }],
      }, intent)
      else agent.session.append('system/message', { turn, step, message: createSystemMessage('') }, intent)
      changed = true
    }
    scanned = true
    return changed ? { ...decision, startsRequestSeries: true } : decision
  })
}
