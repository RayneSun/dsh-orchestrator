import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { ToolDispatchExecution, ToolExecution } from '@deepseek-ai/dsh-tools'
import { parseScheduledTurn, type ScheduledTurnContext } from '../native-schedules.ts'
import type { ArtifactDelivery, ProgressStep } from '../types.ts'
import type { ModelAttribution } from '../model-info.ts'

type Origin = { taskId: string; schedule?: never } | { taskId?: never; schedule: ScheduledTurnContext }
type ResumeSource = { eventId: string; queuedMessageIds: readonly string[] }

export interface WorkerExecution {
  readonly id: string
  readonly turn: number
  readonly messageId: string
  readonly origin: Origin
  readonly userInput?: { message: UserMessage; resumeFrom?: string }
  resumeCommit?: Promise<void>
  concludingCalls?: Map<string, string[]>
  progressSteps?: ProgressStep[]
  readonly rootCalls: Set<string>
  readonly artifacts?: Map<string, { artifact: ArtifactDelivery; succeeded: boolean }>
  readonly presentedFiles?: Set<string>
  completedFiles?: string[]
  readonly controller: AbortController
  entered: boolean
  revoked: boolean
  interactionsClosed: boolean
  model?: ModelAttribution
}

/** A recovered inbox can still contain dispatch messages whose process-local execution ended. */
export function discardRecoveredDispatches(inbox: Agent['inbox']): void {
  for (const [target, messages] of [['next-turn', inbox.nextTurn], ['next-step', inbox.nextStep]] as const) {
    for (let index = messages.length - 1; index >= 0; index--) {
      if (messages[index].source.kind === 'orchestrator') inbox.splice(target, index, 1, [])
    }
  }
}

/** Live RC1 lineage, scoped to one Worker Agent. Durable Task records are owned by the service. */
export class WorkerExecutions {
  endingPause?: { taskId: string; source: ResumeSource; commit: Promise<void> }
  private readonly queued = new Map<UserMessage['id'], string>()
  private readonly stepCalls = new Set<string>()
  private readonly calls = new Map<symbol, WorkerExecution>()
  private openTurn?: number
  private lastTurn = 0
  private execution?: WorkerExecution
  private managedTools?: (active: boolean) => void

  constructor(
    private readonly revokeInteraction?: (rootCallId: string) => void,
    private readonly removePending?: (messageId: UserMessage['id']) => void,
  ) {}

  trackManagedTools(update: (active: boolean) => void): () => void {
    this.managedTools = update
    update(Boolean(this.active()?.origin.taskId))
    return () => {
      this.managedTools = undefined
      update(false)
    }
  }

  enqueue(messageId: UserMessage['id'], taskId: string): void {
    this.queued.set(messageId, taskId)
  }

  discard(messageId: UserMessage['id']): string | undefined {
    const taskId = this.queued.get(messageId)
    this.queued.delete(messageId)
    return taskId
  }

  start(turn: number): void {
    if (turn <= this.lastTurn) return
    this.close()
    this.openTurn = this.lastTurn = turn
  }

  claim(message: UserMessage, turn: number, receivedAt: string, userTask?: { taskId: string; source?: ResumeSource }): void {
    const dispatchedTaskId = this.discard(message.id)
    if (turn !== this.openTurn) return
    const input = message.source.kind === 'user' && !userTask?.source?.queuedMessageIds.includes(message.id)
      ? userTask : undefined
    const current = this.execution
    const dispatch = message.source.kind === 'orchestrator' ? dispatchedTaskId : undefined
    // A claimed batch can mix sources. Prefer the dispatch binding, then a human message, then a schedule.
    const taskId = dispatch ?? input?.taskId
    if (current) {
      const supersedes = current.origin.schedule ? taskId : current.userInput && dispatch
      if (current.entered || !supersedes) return
    }
    let origin: Origin
    if (taskId) origin = { taskId }
    else if ((message.source.kind as string) === 'schedule') {
      origin = { schedule: parseScheduledTurn(message, receivedAt) ?? { scheduleIds: [], receivedAt } }
    } else return
    current?.controller.abort()
    this.execution = {
      id: crypto.randomUUID(), turn, messageId: message.id, origin, rootCalls: new Set(), controller: new AbortController(),
      ...(input && { userInput: { message, resumeFrom: input.source?.eventId } }),
      ...(taskId && { artifacts: new Map(), presentedFiles: new Set<string>() }),
      entered: false, revoked: false, interactionsClosed: false,
    }
    this.managedTools?.(Boolean(taskId))
  }

  continuation(turn: number): WorkerExecution | undefined {
    const execution = this.execution
    return execution?.turn === turn && execution.userInput?.resumeFrom ? execution : undefined
  }

  enter(messageId: string): WorkerExecution | undefined {
    const execution = this.active()
    if (execution?.messageId === messageId && !execution.entered) {
      execution.entered = true
      return execution
    }
  }

  active(): WorkerExecution | undefined {
    return this.execution && !this.execution.controller.signal.aborted ? this.execution : undefined
  }

  isLive(execution: WorkerExecution): boolean {
    return this.active() === execution && execution.entered
  }

  admitsDispatch(messageId: string): boolean {
    const execution = this.active()
    return Boolean(execution?.origin.taskId && execution.messageId === messageId)
  }

  rootCall(turn: number, callId: string): WorkerExecution | undefined {
    const execution = this.execution
    if (!execution?.entered || execution.turn !== turn) return undefined
    this.stepCalls.add(callId)
    execution.rootCalls.add(callId)
    if (execution.interactionsClosed) this.revokeInteraction?.(callId)
    return execution.revoked ? undefined : execution
  }

  bind(exec: ToolDispatchExecution): WorkerExecution | undefined {
    const execution = this.execution
    if (!execution?.origin.taskId || !execution.entered || !this.stepCalls.has(exec.rootCallId)) return undefined
    this.calls.set(exec.token, execution)
    exec.signal = AbortSignal.any([exec.signal, execution.controller.signal])
    return execution
  }

  release(token: symbol): void {
    this.calls.delete(token)
  }

  fromTool(exec: ToolExecution): WorkerExecution {
    exec.signal.throwIfAborted()
    const execution = this.calls.get(exec.token)
    if (!execution?.origin.taskId || !this.isLive(execution)) throw new Error('当前工具调用不属于有效的受管 Worker 轮次')
    return execution
  }

  endStep(turn: number): void {
    if (turn === this.openTurn) this.stepCalls.clear()
  }

  /** Keep the native tool lifetime open so a duplicate terminal report can return its receipt. */
  closeInteractions(execution: WorkerExecution): void {
    if (!execution.origin.taskId || execution.interactionsClosed) return
    execution.interactionsClosed = true
    for (const rootCallId of execution.rootCalls) this.revokeInteraction?.(rootCallId)
  }

  invalidate(reason: Error, taskId?: string): WorkerExecution | undefined {
    for (const [id, queuedTaskId] of this.queued) {
      if (taskId && queuedTaskId !== taskId) continue
      this.queued.delete(id)
      this.removePending?.(id)
    }
    const execution = this.active()
    if (execution && (!taskId || execution.origin.taskId === taskId)) {
      execution.revoked = true
      execution.controller.abort(reason)
      this.closeInteractions(execution)
      this.managedTools?.(false)
      return execution
    }
  }

  finish(turn: number): WorkerExecution | undefined {
    if (turn !== this.openTurn) return undefined
    const execution = this.execution
    this.close()
    return execution
  }

  private close(): void {
    this.execution?.controller.abort(new Error('子会话轮次已结束，停止等待用户作答'))
    this.execution = undefined
    this.managedTools?.(false)
    this.openTurn = undefined
    this.stepCalls.clear()
    this.calls.clear()
  }
}
