import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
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
  read(sessionId: string): { requests: (ExecutionOrigin & { requestId: string; status: string; card: { title: string } })[] }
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

export function pendingWorkerRequests(core: InteractionCore, sessionId: string, execution: WorkerExecution) {
  return core.read(sessionId).requests.filter(request => request.status === 'pending'
    && request.sessionId === sessionId && execution.rootCalls.has(request.rootCallId))
}

export function revokeWorkerInteraction(ctx: Context, sessionId: string, rootCallId: string): void {
  try { requireInteractionCore(ctx).revokeExecution({ sessionId, rootCallId }) }
  catch (error) { ctx.logger.warn(`orchestrator: revoke Core call ${rootCallId} failed: ${String(error)}`) }
}
