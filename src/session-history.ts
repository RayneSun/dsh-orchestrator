import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { createSystemMessage } from '@deepseek-ai/dsh-llm'
import type { SessionSeq } from '@deepseek-ai/dsh-session'

/** RC3 proposes a step before opening it and forbids appending inside a session observer. */
export function retireHistoryNodes(ctx: Context, agent: Agent, turn: number, step: number,
  signal: AbortSignal, nodes: ReadonlySet<SessionSeq>): void {
  if (!nodes.size || signal.aborted) return
  const session = agent.session
  let closed = false
  const dispose = () => {
    closed = true
    off()
    signal.removeEventListener('abort', dispose)
  }
  const off = ctx.on('session/event', (owner, event) => {
    if (owner !== session) return
    if (event.type === 'turn/end' && event.data.turn === turn) return dispose()
    if (event.type === 'step/end' && event.data.turn === turn && event.data.step === step) return dispose()
    if (event.type !== 'step/start' || event.data.turn !== turn || event.data.step !== step) return
    queueMicrotask(() => {
      if (closed) return
      dispose()
      if (agent.session !== session) return
      try {
        for (const seq of nodes) {
          if (!session.surface.nodes.includes(seq)) continue
          session.append('system/message', { turn, step, message: createSystemMessage('') }, {
            surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq],
          })
        }
      } catch (error) {
        ctx.logger.warn(`orchestrator: retire session history failed: ${String(error)}`)
      }
    })
  })
  signal.addEventListener('abort', dispose, { once: true })
}
