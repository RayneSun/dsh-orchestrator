import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createSystemMessage, type ContextFormed, type SystemMessage } from '@deepseek-ai/dsh-llm'
import { joinContextSections, PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import { NAVI_ENGLISH_NAME, NAVI_NAME } from '../identity.ts'
import { hasLeadMemoryCapability } from '../messages.ts'
import { LEAD_PRESET } from '../workers/catalog.ts'
import { skillLookup } from '../workers/module-context.ts'
import type { SkillRegistry } from '../workers/skills.ts'
import { legacyMemoryContextName, memoryContextName, memoryReadToolName, memorySkillName } from './names.ts'

const legacyMemoryInstructions = 'orchestrator:memory-instructions'
const cleared = '此前查阅的长期记忆已退出当前上下文。'

function runtimeSections(source: { kind: string }) {
  const context = source as typeof source & ContextFormed
  return context.kind === 'runtime-context' && context.form === 'snapshot' ? context.sections : undefined
}

function memoryCatalog(source: { kind: string }): { name: string }[] | undefined {
  const { entries } = source as { entries?: { name: string }[] }
  if (source.kind === 'skill-catalog' && Array.isArray(entries) && entries.some(entry => entry?.name === memorySkillName)) return entries
}

function memoryCall(name: string, args: string): boolean {
  if (name === memoryReadToolName || name === 'hippocampus_catalog') return true
  if (name !== 'skill') return false
  try { return (JSON.parse(args) as { name?: string } | null)?.name === memorySkillName }
  catch { return false }
}

function evolvedInstructions(content: readonly { type: string; text?: string }[], root: string): boolean {
  const base = root.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return content.some(block => block.type === 'text' && block.text?.includes(`\nBase directory for this skill: ${base}/skills/`))
}

function staleMemoryPrompt(message: SystemMessage, showLeadCapability: boolean): boolean {
  return message.source.sections?.some(section => {
    if (section.state !== 'active') return false
    const block = message.content[section.contentIndex]
    if (block?.type !== 'text') return false
    if (section.name === legacyMemoryInstructions) return block.text.includes('# 长期记忆')
    if (section.name !== PERSONA_PREFIX_SECTION) return false
    return block.text.startsWith('你是用户的主控助理')
      || (block.text.startsWith(`你是${NAVI_NAME}（${NAVI_ENGLISH_NAME}）`) && hasLeadMemoryCapability(block.text) !== showLeadCapability)
  }) === true
}

/** Keep a single current memory snapshot in the request surface while preserving original transcript events. */
export function installMemoryHistory(host: Context, enabledPreset: (agent: Agent) => string | undefined, memoryRoot: () => string) {
  const scannedWhileDisabled = new WeakMap<Agent, number>()
  return host.on('agent/pre-step', async ({ agent, turn, step, signal }, next) => {
    const preset = enabledPreset(agent)
    let changed = false
    // Let native tool-skill assemble its replacement after invalid catalogs leave the surface.
    if (preset === 'standard') {
      const registry = host.get('skills') as SkillRegistry | undefined
      const snapshot = await registry?.snapshot(skillLookup(host, agent, signal))
      if (snapshot?.complete) {
        const names = new Set(snapshot.skills.map(skill => skill.name))
        for (const seq of [...agent.session.surface.nodes]) {
          const event = agent.session.eventAt(seq)
          if (event?.type !== 'user/message' || !memoryCatalog(event.data.source)?.some(skill => !names.has(skill.name))) continue
          agent.session.append('system/message', { turn, step, message: createSystemMessage('') }, {
            surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq],
          })
          changed = true
        }
      }
    }
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const active = preset !== undefined
    const root = active ? '' : memoryRoot()
    for (const { seq, isEmpty } of [...agent.session.surface.systemNodes]) {
      if (isEmpty) continue
      const event = agent.session.eventAt(seq)
      if (event?.type !== 'system/message' || !staleMemoryPrompt(event.data.message, preset === LEAD_PRESET)) continue
      agent.session.append('system/message', { turn, step, message: createSystemMessage('') }, {
        surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq],
      })
      changed = true
    }
    const refreshing = decision.messages.some(message => runtimeSections(message.source) !== undefined)
    const catalogUpdated = decision.messages.some(message => (message.source as { kind: string }).kind === 'skill-catalog')
    if (active) {
      scannedWhileDisabled.delete(agent)
      if (step !== 1 && !refreshing && !catalogUpdated) return changed ? { ...decision, startsRequestSeries: true } : decision
    }
    const after = active ? -1 : scannedWhileDisabled.get(agent) ?? -1
    let scanned = after
    for (const seq of [...agent.session.surface.nodes]) {
      if (seq <= after) continue
      scanned = Math.max(scanned, seq)
      const event = agent.session.eventAt(seq)
      const intent = { surfaceOp: { op: 'replace' as const, startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] }
      if (event?.type === 'user/message') {
        const source = event.data.source as { kind: string; name?: string }
        const retiredCatalog = (!active || catalogUpdated) && memoryCatalog(source)
        const retiredInvocation = !active && source.kind === 'skill-invocation'
          && (source.name === memorySkillName || evolvedInstructions(event.data.content, root))
        const sections = runtimeSections(source)
        const remaining = sections?.filter(({ name }) => name !== legacyMemoryContextName
          && (name !== memoryContextName || active && !refreshing))
        if (!retiredCatalog && !retiredInvocation && remaining?.length === sections?.length) continue
        if (remaining?.length) {
          const content = joinContextSections(remaining).replace(/<\/system-reminder\s*>/gi, tag => `<\\${tag.slice(1)}`)
          agent.session.append('user/message', {
            ...event.data,
            source: { ...event.data.source, form: 'snapshot', sections: remaining } as typeof event.data.source,
            content: [{ type: 'text', text: `<system-reminder>\n${content}\n</system-reminder>` }],
          }, intent)
        } else {
          agent.session.append('system/message', { turn, step, message: createSystemMessage('') }, intent)
        }
      } else if (!active && event?.type === 'tool/result' && !event.data.message.isError) {
        const call = event.sourceEventSeqs?.map(origin => agent.session.eventAt(origin)).find(origin => origin?.type === 'tool/call')
        if (!call || !(memoryCall(call.data.name, call.data.arguments)
          || call.data.name === 'skill' && evolvedInstructions(event.data.message.content, root))) continue
        agent.session.append('tool/result', {
          ...event.data, message: { ...event.data.message, content: [{ type: 'text', text: cleared }] },
        }, intent)
      } else continue
      changed = true
    }
    if (!active) scannedWhileDisabled.set(agent, scanned)
    return changed ? { ...decision, startsRequestSeries: true } : decision
  }, { prepend: true })
}
