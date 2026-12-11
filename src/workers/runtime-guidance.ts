import type { Agent } from '@deepseek-ai/dsh-agent'
import { createSystemMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { joinContextSections } from '@deepseek-ai/dsh-system-prompt'

export function watchRuntimeGuidance(agent: Agent, name: string, read: (signal: AbortSignal) => string,
  keep: (dispose: () => unknown) => void): void {
  let previous: string | undefined
  keep(agent.ctx.on('agent/pre-step', async ({ agent: owner, turn, step, signal }, next) => {
    const decision = await next()
    if (owner !== agent || decision.kind !== 'enter') return decision
    const current = read(signal)
    if (previous === current) return decision
    const retired = retireRuntimeGuidance(agent.session, turn, step, name, current)
    const changed = previous !== undefined || Boolean(current)
    previous = current
    return retired || changed ? { ...decision, startsRequestSeries: true } : decision
  }))
}

/** Keep prior runtime snapshots from carrying instructions for tools that have since changed. */
export function retireRuntimeGuidance(session: Agent['session'], turn: number, step: number, name: string, current: string): boolean {
  let retired = false
  for (const seq of [...session.surface.nodes]) {
    const event = session.eventAt(seq)
    if (event?.type !== 'user/message') continue
    const source = event.data.source as { kind: string } & ContextFormed
    if (source.kind !== 'runtime-context' || source.form !== 'snapshot') continue
    const guidance = source.sections.find(section => section.name === name)
    if (!guidance || guidance.text === current) continue
    retired = true
    const sections = source.sections.filter(section => section.name !== name)
    const intent = { surfaceOp: { op: 'replace' as const, startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] }
    if (sections.length === 0) {
      session.append('system/message', { turn, step, message: createSystemMessage('') }, intent)
    } else {
      session.append('user/message', {
        ...event.data,
        source: { ...source, sections } as typeof event.data.source,
        content: [{ type: 'text', text: joinContextSections(sections) }],
      }, intent)
    }
  }
  return retired
}
