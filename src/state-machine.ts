import type { BlockReasonCode, ConversationRecord, DeliveryToggles, TaskRecord, TaskStatus, TaskRunningInput, TaskCompletedInput, TaskFailedInput } from './types.ts'
import { defaultDeliveryToggles, terminalTaskStatuses } from './types.ts'
import { isUnfinishedTask } from './task-lifecycle.ts'

export class StateError extends Error {
  constructor(public code: string, message: string) {
    super(message)
    this.name = 'StateError'
  }
}

const transitions: Record<TaskStatus, readonly TaskStatus[]> = {
  queued: ['running', 'input_required', 'paused', 'completed', 'failed', 'interrupted'],
  running: ['running', 'input_required', 'paused', 'completed', 'failed', 'interrupted'],
  input_required: ['running', 'input_required', 'paused'],
  paused: ['running', 'failed', 'interrupted'],
  completed: [],
  failed: [],
  interrupted: [],
}

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return transitions[from].includes(to)
}

export function isTerminal(status: TaskStatus): boolean {
  return (terminalTaskStatuses as readonly TaskStatus[]).includes(status)
}

export type WorkerTurnEndCause = 'manual_stop' | 'revision'

/**
 * Distinguish durable cancellation causes recorded on turn/end. A user stop
 * must notify Lead; an ancestor cancellation is an orchestrator revision.
 */
export function classifyWorkerTurnEnd(reason: unknown): WorkerTurnEndCause | undefined {
  if (!reason || typeof reason !== 'object') return undefined
  const aborted = reason as { kind?: unknown; reason?: unknown }
  if (aborted.kind !== 'aborted' || !aborted.reason || typeof aborted.reason !== 'object') return undefined
  const cause = (aborted.reason as { kind?: unknown }).kind
  if (cause === 'user') return 'manual_stop'
  if (cause === 'parent') return 'revision'
  return undefined
}

function touch<T extends { revision: number; updatedAt: string }>(value: T, at: string): T {
  return { ...value, revision: value.revision + 1, updatedAt: at }
}

export function startConversation(conv: ConversationRecord, at = new Date().toISOString()): ConversationRecord {
  if (conv.state !== 'provisioning') throw new StateError('invalid_conversation_transition', 'conversation is not provisioning')
  return { ...touch(conv, at), state: 'running' }
}

export function failConversation(conv: ConversationRecord, at = new Date().toISOString()): ConversationRecord {
  if (conv.state === 'failed') return conv
  return { ...touch(conv, at), state: 'failed' }
}

export function activateConversation(conv: ConversationRecord, taskId: string, at = new Date().toISOString()): ConversationRecord {
  if (conv.activeTaskId && conv.activeTaskId !== taskId) {
    throw new StateError('conversation_busy', `conversation ${conv.id} already runs task ${conv.activeTaskId}`)
  }
  if (conv.state === 'failed') throw new StateError('conversation_failed', `conversation ${conv.id} has failed`)
  if (conv.state === 'provisioning') return { ...touch(conv, at), activeTaskId: taskId, lastTaskId: taskId }
  return { ...touch(conv, at), state: 'running', activeTaskId: taskId, lastTaskId: taskId }
}

/**
 * input_required 阻塞等待作答：会话聚合状态同步为待决策（消费方约定非 idle 会话读 Conversation.state），
 * 但轮次未结束——activeTaskId 保留，Core 无待答请求后回 running 并重开同一 TaskRun。
 */
export function awaitingConversation(conv: ConversationRecord, at = new Date().toISOString()): ConversationRecord {
  return { ...touch(conv, at), state: 'input_required' }
}

export function pauseConversation(conv: ConversationRecord, taskId: string, at: string): ConversationRecord {
  return { ...touch(conv, at), state: 'paused', activeTaskId: taskId, lastTaskId: taskId }
}

export function pauseTask(task: TaskRecord, details: Omit<NonNullable<TaskRecord['pause']>, 'pausedAt'>,
  source: NonNullable<TaskRecord['pauseSource']>, at: string): TaskRecord {
  if (!canTransition(task.status, 'paused')) throw new StateError('invalid_task_transition', 'task cannot pause')
  return {
    ...touch(task, at), status: 'paused', startedAt: task.startedAt ?? task.createdAt,
    pause: { ...details, pausedAt: at }, pauseSource: source,
    questionRequestId: undefined, pendingRequests: undefined, delivery: undefined,
  }
}

function endPause(task: TaskRecord, at: string): TaskRecord {
  if (!task.pause) return task
  const elapsed = Date.parse(at) - Date.parse(task.pause.pausedAt)
  return {
    ...task, pause: undefined, pauseSource: undefined,
    pausedMs: (task.pausedMs ?? 0) + (Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0),
  }
}

export function resumeTask(task: TaskRecord, at: string): TaskRecord {
  if (task.status !== 'paused') throw new StateError('invalid_task_transition', 'task is not paused')
  return { ...touch(endPause(task, at), at), status: 'running', lastResumedAt: at,
    startedAt: task.startedAt ?? task.createdAt }
}

export function settleConversation(
  conv: ConversationRecord,
  task: TaskRecord,
  at = new Date().toISOString(),
): ConversationRecord {
  const state = task.status === 'completed' || task.status === 'failed' || task.status === 'interrupted'
    // Worker 上报失败/中断时，持久子会话本身仍可复用；Host 致命错误会再 failConversation。
    ? 'idle'
    : task.status === 'input_required'
      ? 'input_required'
      : conv.state
  return { ...touch(conv, at), state, activeTaskId: null, lastTaskId: task.id }
}

/**
 * API 的最近派发主题链：去重、保序、最多 5 个。
 * Roster 不读取此字段，而是实时投影任务记录。
 */
export function appendOutlineSubject(
  conv: ConversationRecord,
  subject: string,
  at = new Date().toISOString(),
): ConversationRecord {
  const text = subject.trim()
  if (!text) return conv
  const history = conv.outline.summary.split('｜').map(item => item.trim()).filter(Boolean)
  const next = [...history.filter(item => item !== text), text].slice(-5)
  const summary = next.join('｜')
  if (summary === conv.outline.summary) return conv
  return { ...touch(conv, at), outline: { ...conv.outline, summary } }
}

/** Worker 上报的终态自动挂起投递；静默任务与 interrupted 不投递。 */
function withTerminalDelivery(task: TaskRecord, status: TaskStatus): TaskRecord['delivery'] {
  return !task.silent && isTerminal(status)
    ? { state: 'pending', attempts: 0 }
    : undefined
}

/**
 * 投递开关判定（设置页，volatile 即时生效）：关闭的终态不投递。
 * toggles 缺失（未注入配置）时按默认值处理（仅三种终态可投递）。
 */
export function deliveryEnabledFor(toggles: DeliveryToggles | undefined, status: TaskStatus): boolean {
  const resolved = toggles ?? defaultDeliveryToggles
  switch (status) {
    case 'paused':
    case 'input_required': return false
    case 'completed': return resolved.completed
    case 'failed': return resolved.failed
    case 'interrupted': return resolved.interrupted
    default: return true
  }
}

/**
 * 投递开关在服务层的统一闸门：开关关闭的终态剥掉 pending（与 silent 同效）。
 * 只影响"消息是否回投主会话"，任务状态/进度/待办的持久化与 roster、看板更新不受影响。
 */
export function gateTaskDelivery(task: TaskRecord, toggles: DeliveryToggles | undefined): TaskRecord {
  if (task.delivery?.state !== 'pending' || deliveryEnabledFor(toggles, task.status)) return task
  const { delivery: _dropped, ...rest } = task
  return rest
}

/** 状态上报成功后是否直接结束本轮推理：终态（completed/failed）全部结束，其余继续。 */
export function statusConcludesTurn(status: string | undefined): boolean {
  return status === 'completed' || status === 'failed'
}

/** 任务状态变化及 Core 待答投影。 */
export type TaskTransitionInput =
  | ({ status: 'running' } & TaskRunningInput)
  | ({ status: 'input_required', pendingRequests: NonNullable<TaskRecord['pendingRequests']> } & TaskRunningInput)
  | ({ status: 'completed' } & TaskCompletedInput)
  | ({ status: 'failed' } & TaskFailedInput)

export function transitionTask(task: TaskRecord, input: TaskTransitionInput, at = new Date().toISOString()): TaskRecord {
  if (!canTransition(task.status, input.status)) {
    throw new StateError('invalid_task_transition', `task cannot move from ${task.status} to ${input.status}`)
  }
  const isInputRequired = input.status === 'input_required'
  const isFailed = input.status === 'failed'
  const isCompleted = input.status === 'completed'
  const terminal = isTerminal(input.status)
  const updated = task.status === 'paused' && input.status === 'running' ? resumeTask(task, at) : touch(endPause(task, at), at)
  return {
    ...updated,
    status: input.status,
    header: input.header ?? task.header,
    progressNote: input.progressNote ?? task.progressNote,
    // 拍平存储：终态字段整体重写，非对应终态字段清空（同一 TaskRun 只保留最后一份终态数据）。
    result: isCompleted ? input.result : undefined,
    artifacts: isCompleted ? input.artifacts : undefined,
    uiRef: isCompleted ? input.uiRef : undefined,
    questionRequestId: undefined,
    pendingRequests: isInputRequired ? input.pendingRequests : undefined,
    error: isFailed ? input.error : undefined,
    reasonCode: isFailed ? input.reasonCode : undefined,
    ...terminal
      ? { endedAt: at, delivery: withTerminalDelivery(task, input.status) }
      : { startedAt: task.startedAt ?? at },
  }
}

export function failTask(
  task: TaskRecord,
  error: string,
  at = new Date().toISOString(),
  options: { reasonCode?: BlockReasonCode } = {},
): TaskRecord {
  if (!isUnfinishedTask(task.status)) return task
  return {
    ...touch(endPause(task, at), at),
    status: 'failed',
    questionRequestId: undefined,
    pendingRequests: undefined,
    error,
    ...options.reasonCode ? { reasonCode: options.reasonCode } : {},
    endedAt: at,
    ...task.silent ? {} : { delivery: { state: 'pending' as const, attempts: 0 } },
  }
}

/** 进程重启时任务仍在运行：保留进展并标记中断，不冒充用户提问；恢复后可在同一子会话继续。 */
export function interruptTaskAfterRestart(task: TaskRecord, at = new Date().toISOString()): TaskRecord {
  if (!isUnfinishedTask(task.status)) return task
  return {
    ...touch(endPause(task, at), at),
    status: 'interrupted',
    questionRequestId: undefined,
    pendingRequests: undefined,
    cancelledReason: '服务重启导致执行中断，已有进展已保留',
    endedAt: at,
    delivery: undefined,
  }
}

/** 改单/补充需求时旧任务进入 interrupted；手动停止若需通知，由调用方补 delivery。 */
export function interruptTaskForRevision(task: TaskRecord, reason: string, at = new Date().toISOString()): TaskRecord {
  if (!isUnfinishedTask(task.status)) return task
  return {
    ...touch(endPause(task, at), at),
    status: 'interrupted',
    questionRequestId: undefined,
    pendingRequests: undefined,
    cancelledReason: reason,
    delivery: undefined,
    endedAt: at,
  }
}

/** 把 Conversation 从旧活动任务原子切换到改单后的新任务；不能走普通 activate 的 busy 校验。 */
export function reviseConversation(
  conv: ConversationRecord,
  nextTaskId: string,
  at = new Date().toISOString(),
): ConversationRecord {
  if (conv.state === 'failed') throw new StateError('conversation_failed', `conversation ${conv.id} has failed`)
  return {
    ...touch(conv, at),
    state: 'running',
    activeTaskId: nextTaskId,
    lastTaskId: nextTaskId,
  }
}
