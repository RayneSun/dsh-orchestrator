import type { Agent } from '@deepseek-ai/dsh-agent'
import { createSystemMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { joinContextSections } from '@deepseek-ai/dsh-system-prompt'

/** Keep prior runtime snapshots from carrying instructions for tools that have since changed. */
export function retireRuntimeGuidance(session: Agent['session'], turn: number, step: number, name: string, current: string): void {
  for (const seq of [...session.surface.nodes]) {
    const event = session.eventAt(seq)
    if (event?.type !== 'user/message') continue
    const source = event.data.source as { kind: string } & ContextFormed
    if (source.kind !== 'runtime-context' || source.form !== 'snapshot') continue
    const guidance = source.sections.find(section => section.name === name)
    if (!guidance || guidance.text === current) continue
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
}
