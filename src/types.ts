import { z } from 'zod'
import { readWorkerBinding, workerTypePattern } from './workers/catalog.ts'
import { normalizeTimePoint, resolveScheduleTimes } from './schedule-time.ts'
export { normalizeTimePoint, normalizeDateOnly, isDateOnly, resolveScheduleTimes, scheduleConsistencyError } from './schedule-time.ts'

const conversationStates = ['provisioning', 'running', 'idle', 'input_required', 'paused', 'failed'] as const
export const activeTaskStatuses = ['queued', 'running'] as const
/** 真正结束 TaskRun 的状态；input_required 仍在同一轮阻塞等待。 */
export const terminalTaskStatuses = ['completed', 'failed', 'interrupted'] as const
const taskStatuses = [...activeTaskStatuses, 'input_required', 'paused', ...terminalTaskStatuses] as const

/** 设置页的终态投递开关（volatile，即时生效）；问题卡永不投递 Lead。 */
export interface DeliveryToggles {
  completed: boolean
  failed: boolean
  interrupted: boolean
}

export const defaultDeliveryToggles: DeliveryToggles = {
  completed: true,
  failed: true,
  interrupted: true,
}
export const blockReasonCodes = ['permission_denied', 'configuration', 'dependency', 'network', 'resource', 'runtime'] as const

const trimmed = z.string().trim().min(1)
const taskPauseSchema = z.object({ reason: trimmed, instruction: trimmed, pausedAt: z.string() }).strict()
const taskPromptSchema = z.string().regex(/\S/u, '任务需求不能为空')

const now = () => new Date().toISOString()

/** 日程时间点：宽松输入（startAt/endAt/remindAt 共用），输出归一化 ISO 8601 带时区。 */
const scheduleReminderTimeSchema = z.string().trim().transform((value, ctx) => {
  const normalized = normalizeTimePoint(value)
  if (!normalized) {
    ctx.addIssue({ code: 'custom', message: `无效时间 "${value}"，合法格式如 "10-28 18:00" 或 "2026-10-28T18:00"` })
    return z.NEVER
  }
  return normalized
})

/** 相对路径：拒绝绝对路径、盘符与 .. 逃逸（日程附件与任务产物共用）。 */
export const relativePathSchema = z.string().trim().min(1).max(500).refine(
  (value) => {
    if (value.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(value)) return false
    return !value.split(/[\\/]/).includes('..')
  },
  { message: '必须是工作区内的相对路径' },
)

/** 日程优先级：P0 紧急且重要 / P1 重要不紧急 / P2 紧急不重要 / P3 有空再做（默认）。 */
export const schedulePriorities = ['P0', 'P1', 'P2', 'P3'] as const
export const schedulePrioritySchema = z.enum(schedulePriorities)

/** 日程链接：http(s) 网址 + 可选显示名。 */
const scheduleLinkSchema = z.object({
  url: z.string().trim().max(2_000).regex(/^https?:\/\//, '链接必须是 http(s) 网址'),
  label: trimmed.max(50).optional(),
}).strict()

/** 日程附件：子工作区相对路径 + 可选显示名。 */
const scheduleAttachmentSchema = z.object({
  path: relativePathSchema,
  name: trimmed.max(100).optional(),
}).strict()

/** 日程联系人：弱结构信息卡（移动端可渲染 tel:/mailto: 动作）。 */
const scheduleContactSchema = z.object({
  name: trimmed.max(50),
  phone: trimmed.max(50).optional(),
  email: z.string().trim().max(200).optional(),
  note: z.string().trim().max(500).optional(),
}).strict()

/** 日程地点：名称 + 可选地址，不做坐标。 */
const scheduleLocationSchema = z.object({
  name: trimmed.max(100),
  address: z.string().trim().max(300).optional(),
}).strict()

/** 日程时间原始输入：startAt/endAt 保持 raw，按 allDay 分叉解析（resolveScheduleTimes）。 */
const scheduleTimeFields = {
  allDay: z.boolean().optional(),
  startAt: z.string().max(40).optional(),
  endAt: z.string().max(40).optional(),
  remindAt: scheduleReminderTimeSchema.optional(),
}

/** 日程结构化内容字段（create/update 共用；时间字段走 scheduleTimeFields 分叉解析）。 */
const scheduleContentFields = {
  links: z.array(scheduleLinkSchema).max(10).optional(),
  attachments: z.array(scheduleAttachmentSchema).max(10).optional(),
  contacts: z.array(scheduleContactSchema).max(5).optional(),
  location: scheduleLocationSchema.optional(),
  // 备注放最后：诱导模型优先填结构化字段，remark 只兜底纯文字说明
  remark: z.string().trim().max(2_000).optional(),
}

/** task_todo 的 create 元素：新建日程（title 静态必填，结构上接触不到 id/status）。 */
export const scheduleCreateSchema = z.object({
  title: trimmed.max(30),
  ...scheduleTimeFields,
  ...scheduleContentFields,
  priority: schedulePrioritySchema.default('P3'),
}).strict().transform((value, ctx) => {
  const times = resolveScheduleTimes(value, ctx)
  if (!times) return z.NEVER
  return { ...value, ...times }
})

/** task_todo 的 update 元素：更新已有日程（id 静态必填，抄自可见清单，禁止编造）。 */
export const scheduleUpdateSchema = z.object({
  id: trimmed,
  status: z.enum(['pending', 'done', 'cancelled']).optional(),
  title: trimmed.max(30).optional(),
  ...scheduleTimeFields,
  ...scheduleContentFields,
  priority: schedulePrioritySchema.optional(),
}).strict().transform((value, ctx) => {
  const times = resolveScheduleTimes(value, ctx, true)
  if (!times) return z.NEVER
  const { allDay: _allDay, startAt: _startAt, endAt: _endAt, ...rest } = value
  return { ...rest, ...times }
})

/** 持久化的用户日程（v2 独立表）：时间强关联，看板"日程"页按日组织；归属子会话仅作回链。 */
export const scheduleObjectSchema = z.object({
  id: trimmed,
  parentSessionId: trimmed,
  conversationId: trimmed,
  title: trimmed.max(30),
  /** 全天日程：true 时 startAt/endAt 为 YYYY-MM-DD 纯日期（endAt 尾日包含）；缺省按有时刻语义。 */
  allDay: z.boolean().default(false),
  startAt: z.string().optional(),
  endAt: z.string().optional(),
  remindAt: z.string().optional(),
  priority: schedulePrioritySchema.default('P3'),
  links: z.array(scheduleLinkSchema).default([]),
  attachments: z.array(scheduleAttachmentSchema).default([]),
  contacts: z.array(scheduleContactSchema).default([]),
  location: scheduleLocationSchema.optional(),
  remark: z.string().trim().max(2_000).optional(),
  status: z.enum(['pending', 'done', 'cancelled']).default('pending'),
  completedBy: z.enum(['user', 'worker']).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict()
export type ScheduleRecord = z.infer<typeof scheduleObjectSchema>

export const progressStepSchema = z.object({
  content: z.string().trim().min(1).max(300),
  status: z.enum(['pending', 'in_progress', 'completed']),
}).strict()
export type ProgressStep = z.infer<typeof progressStepSchema>

/** 最近 dispatch 主题链（Host 维护，最多 5 个）；保留在 API 中，roster 实时读取任务记录。 */
export const outlineSchema = z.object({
  summary: z.string().default(''),
}).strict()

export const deliverySchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('pending'),
    attempts: z.number().int().nonnegative().default(0),
    lastError: z.string().optional(),
  }).strict(),
  z.object({
    state: z.literal('delivered'),
    deliveredAt: z.string(),
    messageId: z.string().min(1),
  }).strict(),
])

/** 旧版问题和选项的工作区媒体格式，供历史记录读取。 */
export const questionMediaSchema = z.object({
  kind: z.enum(['image', 'audio', 'video', 'file']),
  source: relativePathSchema,
  caption: trimmed.max(200).optional(),
  poster: relativePathSchema.optional(),
}).strict()

/** 旧版问题选项。缺失的 ID 在读取历史记录时补齐。 */
const questionOptionSchema = z.object({
  id: trimmed.max(40).optional(),
  label: trimmed.max(100),
  description: trimmed.max(300).optional(),
  preview: questionMediaSchema.optional(),
}).strict()

/** 旧版 Worker 问题格式。存储读取会补齐缺失的题目和选项 ID。 */
export const questionItemInputSchema = z.object({
  id: trimmed.max(40).optional(),
  question: trimmed.max(2_000),
  header: trimmed.max(60).optional(),
  detail: trimmed.max(1_000).optional(),
  media: z.array(questionMediaSchema).max(12).optional(),
  options: z.array(questionOptionSchema).max(10).optional(),
  multi_select: z.boolean().optional(),
}).strict()

/** 持久化的问题（id 已由 Host 补齐）。 */
const questionItemObjectSchema = questionItemInputSchema.required({ id: true }).extend({
  options: z.array(questionOptionSchema.required({ id: true })).max(10).optional(),
})
export type QuestionItem = z.infer<typeof questionItemObjectSchema>

// 早期记录的问题和选项可以省略 ID，读取时按原顺序补齐。
const storedQuestionsSchema = z.preprocess(value => Array.isArray(value) ? value.map((question, index) => {
  if (!question || typeof question !== 'object') return question
  const item = question as Record<string, unknown>
  return {
    ...item,
    id: item.id ?? 'q' + (index + 1),
    options: Array.isArray(item.options) ? item.options.map((option, optionIndex) =>
      option && typeof option === 'object'
        ? { ...option, id: (option as Record<string, unknown>).id ?? 'o' + (optionIndex + 1) }
        : option,
    ) : item.options,
  }
}) : value, z.array(questionItemObjectSchema).max(10))

/** 旧版任务的只读作答记录。 */
export const questionAnswerSchema = z.object({
  id: trimmed,
  selected: z.array(trimmed.max(100)).max(10).default([]),
  custom: trimmed.max(2_000).optional(),
}).strict()
export type QuestionAnswer = z.infer<typeof questionAnswerSchema>

export const DEFAULT_FORGET_DAY = 15
export const archiveInputSchema = z.strictObject({ conversationIds: z.array(trimmed).min(1) })

const baseConversationSchema = z.object({
  id: trimmed,
  childSessionId: trimmed,
  parentSessionId: trimmed,
  title: trimmed,
  type: trimmed.optional(),
  preset: trimmed.optional(),
  mode: trimmed.optional(), // domain v3 历史字段
  workspaceName: z.string().trim().min(1).max(100).optional(),
  workspaceDir: z.string().trim().min(1).optional(),
  outline: outlineSchema,
  activeTaskId: z.string().nullable().default(null),
  lastTaskId: z.string().nullable().default(null),
  archivedAt: trimmed.optional(),
  archivePending: z.boolean().optional(),
  state: z.enum(conversationStates).default('provisioning'),
  revision: z.number().int().nonnegative().default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict()

const uiRefSchema = z.templateLiteral(['ui_', z.string()]).refine(
  value => /^ui_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value),
  'uiRef must be a valid Core reference',
)
export type UiRef = z.infer<typeof uiRefSchema>

const artifactDeliverySchema = z.strictObject({
  path: relativePathSchema,
  deliveryId: trimmed.max(180),
  callId: trimmed,
  rootCallId: trimmed,
  sourceSessionId: trimmed,
  canonicalPath: trimmed,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  presentation: z.strictObject({
    sessionId: trimmed, callId: trimmed, fileIndex: z.number().int().nonnegative(), seq: z.number().int().nonnegative(),
  }).optional(),
})
export type ArtifactDelivery = z.infer<typeof artifactDeliverySchema>

const baseTaskSchema = z.object({
  id: trimmed,
  parentSessionId: trimmed,
  conversationId: trimmed,
  predecessorTaskId: z.string().nullable().default(null),
  subject: trimmed,
  prompt: taskPromptSchema,
  status: z.enum(taskStatuses).default('queued'),
  /** 极简状态标题（最多 8 个字，手机端/折叠态展示），progressNote 的压缩版。长度只在 task_* 输入边界限制，存储层不加约束。 */
  header: z.string().optional(),
  progressNote: z.string().optional(),
  /** 旧版任务的只读问题。 */
  questions: storedQuestionsSchema.optional(),
  questionRequestId: trimmed.optional(), // 旧版请求标识，仅兼容历史记录
  pendingRequests: z.array(z.object({ requestId: trimmed, title: z.string() }).strict()).optional(),
  pause: taskPauseSchema.optional(),
  pauseSource: z.object({
    eventId: trimmed,
    queuedMessageIds: z.array(trimmed),
    requestId: trimmed.optional(),
  }).strict().optional(),
  pausedMs: z.number().int().nonnegative().optional(),
  lastResumedAt: z.string().optional(),
  /** 旧版任务的只读作答留痕。 */
  answers: z.array(questionAnswerSchema).max(10).optional(),
  /** completed 终态的简短结论。结构化明细和制品见 uiRef 与 artifacts。 */
  result: z.string().optional(),
  /** 仅 Host 持久化。从同一次提交恢复 Conversation 与 outbox。 */
  settlement: z.object({
    executionId: trimmed,
    fingerprint: trimmed,
    conversationRevision: z.number().int().nonnegative(),
    artifacts: z.array(artifactDeliverySchema).optional(),
  }).strict().optional(),
  artifacts: z.array(relativePathSchema).optional(),
  card: z.record(z.string(), z.unknown()).optional(), // 历史只读卡片
  uiRef: uiRefSchema.optional(),
  /** 本轮最后一次推理实际传入的模型，以及上游响应返回的路由后模型。 */
  requestedModel: z.string().optional(),
  responseModel: z.string().optional(),
  /** failed 终态：error 必填；reasonCode 标记系统阻碍（Lead 可修复后重派）。 */
  error: z.string().optional(),
  reasonCode: z.enum(blockReasonCodes).optional(),
  cancelledReason: z.string().optional(),
  progressSteps: z.array(progressStepSchema).default([]),
  silent: z.boolean().default(false),
  /** 历史兼容字段：旧 ad-hoc 定时上报标记；不再新增写入或用于看板。 */
  scheduled: z.boolean().optional(),
  /** 当前 Task 创建或关联过的原生定时任务；删除 schedule 也保留历史关联。 */
  scheduleIds: z.array(z.string()).default([]),
  /** 最近一次定时上报来源。 */
  lastScheduleId: z.string().optional(),
  delivery: deliverySchema.optional(),
  revision: z.number().int().nonnegative().default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
}).strict()

// domain v3 内统一历史 Worker 绑定，保留未知类型用于诊断。
function normalizeConversation<T extends { type?: string; mode?: string; preset?: string }>(record: T) {
  const { mode: _legacy, ...fields } = record
  return { ...fields, ...readWorkerBinding(record) }
}

export const conversationSchema = baseConversationSchema.transform(normalizeConversation)
export const taskSchema = baseTaskSchema

export type Outline = z.infer<typeof outlineSchema>
export type ConversationRecord = z.infer<typeof conversationSchema>
export type TaskRecord = z.infer<typeof baseTaskSchema>
export type TaskStatus = TaskRecord['status']
export type BlockReasonCode = (typeof blockReasonCodes)[number]

const snapshotTaskSchema = taskSchema.omit({ settlement: true, questionRequestId: true, pauseSource: true }).extend({
  pauseRequestId: trimmed.optional(),
  /** 由关联 scheduleIds 与原生活动定时任务实时推导，不落库；无活动关联明确返回 false。 */
  hasActiveSchedule: z.boolean().default(false),
})

export const snapshotResultSchema = z.object({
  archivedSources: z.array(z.strictObject({
    id: trimmed, title: trimmed, childSessionId: trimmed, parentSessionId: trimmed,
    workspaceDir: trimmed.optional(), messageIds: z.array(trimmed),
  })).optional(),
  conversations: z.array(baseConversationSchema.extend({
    /** 由宿主定时任务推导，不落库；任一活动 schedule 为 true，否则明确返回 false。 */
    hasActiveSchedule: z.boolean().default(false),
  }).transform(normalizeConversation)),
  tasks: z.array(snapshotTaskSchema),
  schedules: z.array(scheduleObjectSchema.extend({ conversationTitle: z.string() })),
}).strict()

export type Snapshot = z.infer<typeof snapshotResultSchema>
export type TaskSnapshot = Snapshot['tasks'][number]
export type ScheduleSnapshot = Snapshot['schedules'][number]

export function createId(prefix: string): string {
  return `${prefix}_${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`
}

export function timestamp(): string {
  return now()
}

function emptyOutline(): Outline {
  return { summary: '' }
}

export function createConversation(input: {
  id: string
  childSessionId: string
  parentSessionId: string
  title: string
  type?: string
  preset?: string
  workspaceName?: string
  workspaceDir?: string
}): ConversationRecord {
  const ts = timestamp()
  return {
    ...input,
    ...readWorkerBinding(input),
    outline: emptyOutline(),
    activeTaskId: null,
    lastTaskId: null,
    state: 'provisioning',
    revision: 0,
    createdAt: ts,
    updatedAt: ts,
  }
}

export function createTask(input: {
  id: string
  parentSessionId: string
  conversationId: string
  predecessorTaskId: string | null
  subject: string
  prompt: string
  silent?: boolean
}): TaskRecord {
  const ts = timestamp()
  return {
    id: input.id,
    parentSessionId: input.parentSessionId,
    conversationId: input.conversationId,
    predecessorTaskId: input.predecessorTaskId,
    subject: input.subject,
    prompt: input.prompt,
    status: 'queued',
    silent: input.silent ?? false,
    progressSteps: [],
    scheduleIds: [],
    revision: 0,
    createdAt: ts,
    updatedAt: ts,
  }
}

export const conversationIdInputSchema = z.object({
  conversationId: trimmed,
}).strict()


// 子工作区目录名强制英文 slug：中文目录名在 shell/路径拼接场景容易出问题，且跨平台可读性差。
export const workspaceNameSchema = z.string().trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,79}$/, 'workspaceName must be a lowercase slug like daily-news')

export const dispatchInputSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  type: z.string().regex(workerTypePattern).optional(),
  workspaceName: workspaceNameSchema.optional(),
  prompt: taskPromptSchema.max(100_000),
  conversationId: z.string().trim().min(1).optional(),
  silent: z.boolean().optional(),
}).strict().superRefine((value, ctx) => {
  // 新建子会话必须显式给英文目录名；复用已有子会话时沿用原目录，无需传。
  if (!value.conversationId && !value.workspaceName) {
    ctx.addIssue({ code: 'custom', path: ['workspaceName'], message: 'new conversation requires workspaceName (lowercase slug)' })
  }
})

/** task_* 公共字段：header/progressNote（长度只在输入边界限制）。 */
const taskCommonFields = {
  header: trimmed.max(8).optional(),
  progressNote: trimmed.max(500).optional(),
}

export const taskRunningInputSchema = z.object({
  ...taskCommonFields,
}).strict()
export type TaskRunningInput = z.infer<typeof taskRunningInputSchema>

export const taskCompletedInputSchema = z.object({
  ...taskCommonFields,
  result: trimmed.max(50_000),
  artifacts: z.array(relativePathSchema).max(20).optional(),
  uiRef: uiRefSchema.optional(),
}).strict()
export type TaskCompletedInput = z.infer<typeof taskCompletedInputSchema>

export const taskFailedInputSchema = z.object({
  ...taskCommonFields,
  error: trimmed.max(10_000),
  reasonCode: z.enum(blockReasonCodes).optional(),
}).strict()
export type TaskFailedInput = z.infer<typeof taskFailedInputSchema>

export const taskTodoInputSchema = z.object({
  create: z.array(scheduleCreateSchema).max(50).optional(),
  update: z.array(scheduleUpdateSchema).max(50).optional(),
}).strict().refine(
  value => (value.create?.length ?? 0) + (value.update?.length ?? 0) > 0,
  { message: 'task_todo requires create or update' },
)
export type TaskTodoInput = z.infer<typeof taskTodoInputSchema>

/** 三个状态上报工具的 schema 查找表（service 按工具名取用）。 */
export const taskReportInputSchemas = {
  running: taskRunningInputSchema,
  completed: taskCompletedInputSchema,
  failed: taskFailedInputSchema,
} as const
export type TaskReportStatus = keyof typeof taskReportInputSchemas

export type DispatchInput = z.infer<typeof dispatchInputSchema>
