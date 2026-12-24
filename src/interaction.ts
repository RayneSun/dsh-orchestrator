import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import type { TaskReportStatus, UiRef } from './types.ts'
import type { WorkerExecution } from './workers/execution.ts'

interface ExecutionOrigin {
  sessionId: string
  callId: string
  rootCallId: string
}

export interface InteractionCore {
  version: string
  createRequestUserInput(options: {
    timeoutMs: null
    workspaceRoot(exec: ToolRunContext): string | undefined
  }): ToolDefinition
  createUi: ToolDefinition
  genui: { name: string; description: string; content: string; source: 'runtime'; invocation: { modelInvocable: boolean; userInvocable: boolean } }
  read(sessionId: string): {
    requests: (ExecutionOrigin & { requestId: string; status: string; card: { title: string }; result?: { status: string } })[]
    updates?: (ExecutionOrigin & { eventId: string; update: { status: string; version: number; payload: unknown } })[]
  }
  subscribe(sessionId: string, notify: () => void): () => void
  bind(exec: ToolRunContext): {
    push(input: { status: string; version: 1; idempotencyKey: string; payload: unknown }):
      Promise<{ status: 'accepted' | 'duplicate'; eventId: string } | { status: 'rejected'; message: string }>
  }
  registerStatus(status: string, version: number, validate: (payload: unknown) => string | undefined): () => void
  revokeExecution(origin: Pick<ExecutionOrigin, 'sessionId' | 'rootCallId'>): boolean
  resolveDisplay(sessionId: string, uiRef: UiRef): (ExecutionOrigin & {
    placement: string
    card: { expanded?: { blocks: { type: string }[] } }
  }) | null
  confirmDelivery?(sourceSessionId: string, deliveryId: string, presentation: {
    presentationSessionId: string; callId: string; fileIndex: number; artifactId: string
  }): boolean
  grantDisplay(sourceSessionId: string, uiRef: UiRef, targetSessionId: string): boolean
}

export function requireInteractionCore(ctx: Context): InteractionCore {
  const core = ctx.get('dshMasterInteraction') as InteractionCore | undefined
  if (!core || typeof core.createRequestUserInput !== 'function'
    || typeof core.subscribe !== 'function' || typeof core.grantDisplay !== 'function') {
    throw new Error('Orchestrator 需要同一 profile 中已启用的 @cmjt/dsh-interaction-core ^0.3.0 的提问与跨会话展示授权服务')
  }
  return core
}

export function taskStatusEvent(status: TaskReportStatus): string {
  return `orchestrator.task.${status}`
}

export const taskPausedEvent = 'orchestrator.task.paused'
export const taskPauseInput = z.object({
  requestId: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(120),
  instruction: z.string().trim().min(1).max(500),
}).strict()

export function workerPause(core: InteractionCore, sessionId: string, execution: WorkerExecution) {
  if (!execution.concludingCalls?.size) return undefined
  const { requests, updates } = core.read(sessionId)
  if (requests.some(request => request.sessionId === sessionId && request.status === 'pending'
    && execution.rootCalls.has(request.rootCallId))) return undefined
  for (const [callId, queuedMessageIds] of execution.concludingCalls) {
    for (const entry of updates ?? []) {
      if (entry.sessionId !== sessionId || entry.callId !== callId || entry.rootCallId !== callId
        || entry.update.status !== taskPausedEvent || entry.update.version !== 1) continue
      const parsed = taskPauseInput.safeParse(entry.update.payload)
      if (!parsed.success) continue
      const { requestId, reason, instruction } = parsed.data
      if (!requests.some(request => request.sessionId === sessionId && request.callId === callId
        && request.rootCallId === callId && request.requestId === requestId
        && request.status === 'resolved' && request.result?.status === 'succeeded')) continue
      return { details: { reason, instruction }, source: { eventId: entry.eventId, queuedMessageIds, requestId } }
    }
  }
}

export function pendingWorkerRequests(core: InteractionCore, sessionId: string, execution: WorkerExecution) {
  return core.read(sessionId).requests.filter(request => request.status === 'pending'
    && request.sessionId === sessionId && execution.rootCalls.has(request.rootCallId))
}

export function revokeWorkerInteraction(ctx: Context, sessionId: string, rootCallId: string): void {
  try { requireInteractionCore(ctx).revokeExecution({ sessionId, rootCallId }) }
  catch (error) { ctx.logger.warn(`orchestrator: revoke Core call ${rootCallId} failed: ${String(error)}`) }
}
