import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { archiveInputSchema, type ConversationRecord, type TaskRecord } from './types.ts'
import { isTerminal } from './state-machine.ts'
import { toJson } from './json.ts'
import { sharedJsonOutput } from './workers/tools.ts'
import { maintenanceScheduleId } from './native-schedules.ts'
import type { WeeklyMaintenance } from './weekly-maintenance.ts'

export const archiveToolName = 'orchestrator_archive'

export function eligibleForArchive(conv: ConversationRecord, last: TaskRecord | undefined, cutoff: number) {
  return !conv.archivedAt && !conv.activeTaskId && (conv.state === 'idle' || conv.state === 'failed')
    && last?.id === conv.lastTaskId && last?.conversationId === conv.id && last.parentSessionId === conv.parentSessionId
    && isTerminal(last.status) && !last.pendingRequests?.length
    && !!last.endedAt && Date.parse(last.endedAt) < cutoff
}

export type ArchiveReview = {
  parentSessionId: string
  candidates: Map<string, number>
  text: string
}

export function archiveTool(execute: (ids: string[], exec: ToolRunContext) => Promise<unknown>, maintenance = false) {
  return defineTool({
    name: archiveToolName,
    description: maintenance ? '仅永久归档本轮候选中已失去复用价值的会话。'
      : '仅在用户明确放弃整个事项或要求清理时永久归档会话。会停止执行，不可恢复。',
    parameters: { conversationIds: { type: 'array', items: { type: 'string' }, required: true, description: '一个或多个会话 ID' } },
    output: sharedJsonOutput,
    execute: async (args: unknown, exec: ToolRunContext) => {
      const { conversationIds } = archiveInputSchema.parse(args)
      return toJson(await execute([...new Set(conversationIds)], exec))
    },
  })
}

/** 复用原生维护会话，但归档权限只在本次调度轮次内有效。 */
export function mountDeclutter(agent: Agent, job: WeeklyMaintenance, keep: (dispose: () => unknown) => void,
  review: () => Promise<ArchiveReview>, commit: (ids: string[], batch: ArchiveReview, signal: AbortSignal) => Promise<unknown>) {
  let current: { turn: number; batch: ArchiveReview } | undefined
  keep(agent.ctx.tools.restrict({ allow: [] }))
  keep(agent.ctx.tools.guard(exec => {
    if (exec.agent === agent && (!current || exec.name !== archiveToolName)) return '断舍离只允许归档本轮候选'
  }))
  keep(agent.ctx.systemPrompt.context({
    name: 'orchestrator:roster', order: 610, required: true, interpolate: false,
    text: () => current?.batch.text ?? '',
  }))
  keep(agent.ctx.on('agent/pre-step', async ({ agent: owner, turn, step, signal }, next) => {
    const decision = await next()
    if (owner !== agent || decision.kind !== 'enter') return decision
    if (agent.session.header.cwd !== job.workspace) return { kind: 'reject' }
    if (step === 1) {
      current = undefined
      const id = maintenanceScheduleId(decision.messages)
      if (!id || !await job.admits(id, agent.session.id)) return { kind: 'reject' }
      const batch = await review()
      signal.throwIfAborted()
      if (!batch.candidates.size) return { ...decision, messages: [] }
      current = { turn, batch }
    }
    return current?.turn === turn ? decision : { kind: 'reject' }
  }))
  keep(agent.ctx.on('session/event', (session, event) => {
    if (session === agent.session && event.type === 'turn/end' && current?.turn === event.data.turn) current = undefined
  }))
  keep(() => { current = undefined })
  keep(agent.ctx.tools.register(archiveTool(async (ids, exec) => {
    exec.signal.throwIfAborted()
    if (exec.agent !== agent || !current) throw new Error('本轮维护已结束')
    return commit(ids, current.batch, exec.signal)
  }, true)))
}
