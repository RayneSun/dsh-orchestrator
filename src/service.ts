import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rmdir } from 'node:fs/promises'
import { Context, Service } from '@deepseek-ai/cordis'
import sz from '@deepseek-ai/schemastery'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { defineTool, type ToolDefinition, type ToolExecution, type ToolExecutionResult, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import { SessionLogOffset, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-api-settings-controller'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-tool-present/types'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import { LEAD_PROMPT_WITH_MEMORY, deliveryNotice, renderWorkerCapabilities, revisionPrompt, todoProjection, todoStatusSection, workerPrompt } from './messages.ts'
import { type ScheduleServiceLike, type SessionActivityGroup } from './host-contracts.ts'
import { DISPATCH_TOOL_PARAMETERS } from './tool-parameters.ts'
import {
  capabilityCatalogRequestSchema, checkWorkerToolsRequestSchema, TYPERT_REMOTE,
  type CapabilityCatalog, type CapabilityCatalogRequest, type CheckWorkerToolsRequest, type CheckWorkerToolsResult,
  type ArchiveConversationRequest, type LeadBindingRequest, type OpenLeadRequest, type SetScheduleStatusRequest, type SnapshotRequest,
} from './remote.ts'
import { toJson } from './json.ts'
import { planScheduleChanges } from './schedule-changes.ts'
import { isWorkerToolForbidden } from './worker-policy.ts'
import { installLeadToolPolicy, leadToolAllowList } from './lead-policy.ts'
import { COMMON_WORKER, WORKER_PRESET, WorkerCatalog, workerTypePattern, type WorkerBinding, type WorkerDefinition } from './workers/catalog.ts'
import { commonWorkerAllowlist, installCommonWorkerPolicy, installSkillHistoryPolicy, permitsCommonWorkerTool } from './workers/common-policy.ts'
import { capabilityToolName, capabilitySkillName, configuredModules, moduleTargets, withBundleModules, type CapabilityModule, type ModuleDocument, type ModuleRole, type WorkerModules } from './workers/modules.ts'
import { discoverBundleModules } from './workers/bundle-modules.ts'
import { filteredModuleSkills, type SkillLookup, type SkillRegistry } from './workers/skills.ts'
import { registerModuleContext } from './workers/module-context.ts'
import { acquireStandardScope, installStandardTools } from './workers/standard-capabilities.ts'
import { commonWorkerCoreTools, commonWorkerToolNames } from './capabilities.ts'
import { discardRecoveredDispatches, WorkerExecutions, type WorkerExecution } from './workers/execution.ts'
import { inspectWorkerArtifact, matchesWorkerArtifact, presentedPaths, resolveWorkerArtifactFiles, workerNoticeIds, type Presented } from './workers/artifact-delivery.ts'
import { normalizeCompletedDisplay } from './workers/completed-display.ts'
import { isWorkerReportTool, registerWorkerTools, sharedJsonOutput } from './workers/tools.ts'
import { pendingWorkerRequests, requireInteractionCore, revokeWorkerInteraction, taskStatusEvent,
  taskPausedEvent, taskPauseInput, workerPause } from './interaction.ts'
import { capabilitySection, installPromptPolicy } from './workers/prompt-policy.ts'
import { normalizeProgressSteps } from './progress.ts'
import { readModelAttribution, withModelAttribution } from './model-info.ts'
import { buildChildWorkspace } from './workspaces.ts'
import { orchestratorDomain } from './storage.ts'
import { archiveTool, archiveToolName, eligibleForArchive, mountDeclutter, type ArchiveReview } from './archive.ts'
import { WeeklyMaintenance } from './weekly-maintenance.ts'
import { installLeadGuards } from './lead-guards.ts'
import { accessibleLeadWorkspace, resolveLeadSession } from './lead-session.ts'
import { buildPresetDefinitions, LEAD_PRESET } from './presets.ts'
import { daydreamTools, MemoryRuntime } from './memory/runtime.ts'
import { evolvedSkillProvider, isMemoryWrite, legacyMemoryPackage, memoryReadToolName, memorySkillName, memoryWrites } from './memory/names.ts'
import {
  activateConversation,
  appendOutlineSubject,
  interruptTaskForRevision,
  reviseConversation,
  failConversation,
  failTask,
  interruptTaskAfterRestart,
  isActiveTask,
  isTerminal,
  awaitingConversation,
  pauseConversation,
  pauseTask,
  resumeTask,
  settleConversation,
  startConversation,
  deliveryEnabledFor,
  gateTaskDelivery,
  classifyWorkerTurnEnd,
  transitionTask,
  type WorkerTurnEndCause,
  type TaskTransitionInput,
} from './state-machine.ts'
import {
  DEFAULT_FORGET_DAY,
  createConversation,
  createId,
  createTask,
  timestamp,
  type ConversationRecord,
  type ProgressStep,
  type Snapshot,
  type ScheduleRecord,
  type TaskRecord,
  relativePathSchema,
  type DeliveryToggles,
  dispatchInputSchema,
  conversationIdInputSchema,
  type DispatchInput,
  taskReportInputSchemas,
  taskTodoInputSchema,
  type TaskReportStatus,
  type TaskCompletedInput,
} from './types.ts'

export { DISPATCH_TOOL_PARAMETERS, TASK_COMPLETED_TOOL_PARAMETERS, TASK_FAILED_TOOL_PARAMETERS, TASK_RUNNING_TOOL_PARAMETERS, TASK_TODO_TOOL_PARAMETERS } from './tool-parameters.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    orchestrator: { kind: 'orchestrator' } & ContextFormed
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'todo/write': { todos: unknown }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context { orchestrator: OrchestratorService }
  interface Events {
    /** V1 外部插件复用已允许转发的通用变更载波；客户端收到后只刷新看板。 */
    'commands/change'(): void
    'app-boot/config-reload'(): void
    'orchestrator/bundle-modules-changed'(): void
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void
  }
}

type DomainType = Domain<typeof orchestratorDomain>
type DispatchProvision =
  | { ok: true; conv: ConversationRecord; task: TaskRecord }
  | { ok: false; result: unknown }

/** schedule/changed 在任务创建/更新、删除、投递时都会触发，合并后再核对，避免每轮触发都全量 list。 */
const SCHEDULE_SYNC_DEBOUNCE_MS = 500

/** 配置及公开 agent.model 选择共用的模型字段。 */
type ReasoningEffort = NonNullable<Agent['options']>['reasoningEffort']
interface ModelSelectionLike {
  provider?: string
  model?: string
  reasoningEffort?: ReasoningEffort
}
type ExactModelSelection = ModelSelectionLike & { provider: string, model: string }
function hasExactModel(selection: ModelSelectionLike | null | undefined): selection is ExactModelSelection {
  return Boolean(selection?.provider && selection.model)
}
const RECOVERY_INTERVAL_MS = 15_000
const TODO_FLUSH_DELAY_MS = 350
const LAUNCH_ACCEPT_TIMEOUT_MS = 120_000
const PERSISTENCE_STAT_TIMEOUT_MS = 5_000
const leadModuleNativeTools = new Set([...leadToolAllowList(), 'request_user_input', 'skill', ...memoryWrites, memoryReadToolName])

function isSessionNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { name?: unknown; message?: unknown }
  return candidate.name === 'SessionPersistenceNotFoundError'
    || typeof candidate.message === 'string' && candidate.message.includes('not found')
}

/** 新建和复用会话共用同一条派发记录构造路径。 */
function buildTask(args: DispatchInput, ids: { id: string; parentSessionId: string; conversationId: string; predecessorTaskId: string | null }): TaskRecord {
  return createTask({
    ...ids,
    subject: args.subject,
    prompt: args.prompt,
    silent: args.silent,
  })
}

function formatRosterTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const now = new Date()
  const sameYear = date.getFullYear() === now.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hour = String(date.getHours()).padStart(2, '0')
  const minute = String(date.getMinutes()).padStart(2, '0')
  return `${sameYear ? '' : `${date.getFullYear()}/`}${month}/${day} ${hour}:${minute}`
}

/** Roster 保持单会话一行：压缩动态文本中的换行，并限制模型上下文占用。 */
function rosterExcerpt(value: string | undefined, limit = 80): string {
  const text = value?.trim().replace(/\s+/g, ' ') ?? ''
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function rosterTaskSegment(active: TaskRecord | undefined, last: TaskRecord | undefined): string {
  const task = active ?? last
  if (!task) return ''
  if (task.status === 'paused') {
    return `｜任务暂停：${rosterExcerpt(task.pause?.reason) || '等待用户在原会话处理'}`
  }
  if (task.status === 'input_required') {
    const titles = task.pendingRequests?.map(item => item.title) ?? task.questions?.map(item => item.question) ?? []
    const text = rosterExcerpt(titles.slice(0, 2).join('；'), 100)
    return `｜待操作：${text || '等待用户作答'}${titles.length > 2 ? '…' : ''}`
  }
  const segment = `｜${active ? '当前' : '最近'}需求：${rosterExcerpt(task.prompt)} [${task.status}]`
  if (active) {
    const progress = [rosterExcerpt(task.header, 8), rosterExcerpt(task.progressNote, 120)].filter(Boolean).join(' — ')
    return `${segment}${progress ? `｜进展：${progress}` : ''}`
  }
  if (task.status === 'completed' && task.result) return `${segment}｜结果：${rosterExcerpt(task.result)}`
  if (task.status === 'failed' && task.error) return `${segment}｜错误：${rosterExcerpt(task.error)}`
  return segment
}

/** 任务编排设置的 volatile 配置引用。get() 读取当前值。 */
interface ConfigRef<T> { get(): T | undefined }
interface OrchestratorConfigRefs {
  deliverOnCompleted?: ConfigRef<boolean>
  deliverOnFailed?: ConfigRef<boolean>
  deliverOnInterrupted?: ConfigRef<boolean>
  workers?: WorkerDefinition[]
  workerProvider?: ConfigRef<string>
  workerModel?: ConfigRef<string>
  workerReasoningEffort?: ConfigRef<string>
  workerModules?: ConfigRef<WorkerModules>
  capabilityModules?: ConfigRef<ModuleDocument[] | null>
  memoryEnabled?: ConfigRef<boolean>
  forgetDay?: ConfigRef<number>
  memoryDir?: string
}

export class OrchestratorService extends TypertRemoteService {
  static inject = [
    'agents', 'sessions', 'storageDomain',
    'sessionController', 'sessionPersistence', 'agentPresets', 'sessionTitle', 'dshMasterInteraction',
    'tools', 'skills', 'systemPrompt',
  ]

  /**
   * 终态投递开关（设置页可配，全部默认开）。
   * 只决定"终态消息是否回投主会话"：上报的状态与进展总是持久化，
   * roster 与看板照常更新——与 silent 的语义分界一致（silent 是整会话不投，开关是按状态不投）。
   */
  static Config = sz.object({
    deliverOnCompleted: sz.boolean().default(true).volatile(),
    deliverOnFailed: sz.boolean().default(true).volatile(),
    deliverOnInterrupted: sz.boolean().default(true).volatile(),
    forgetDay: sz.natural().min(1).default(DEFAULT_FORGET_DAY).volatile(),
    memoryEnabled: sz.boolean().default(true).volatile(),
    memoryDir: sz.string(),
    workers: sz.array(sz.object({
      type: sz.string().required(),
      preset: sz.string().required(),
      description: sz.string(),
      taskTodo: sz.boolean().default(false),
      enabled: sz.boolean().default(true),
    })).default([]),
    workerProvider: sz.string().default('').volatile(),
    workerModel: sz.string().default('').volatile(),
    workerReasoningEffort: sz.string().default('').volatile(),
    workerModules: sz.dict(sz.object({
      description: sz.string().default(''),
      enabled: sz.boolean().default(false),
      tools: sz.array(sz.string().pattern(capabilityToolName)).default([]),
      skills: sz.array(sz.string().pattern(capabilitySkillName)).default([]),
    }), sz.string().pattern(workerTypePattern)).default({}).volatile(),
    capabilityModules: sz.union([sz.array(sz.object({
      yaml: sz.string().required(),
      enabled: sz.array(sz.union(['lead', 'worker'] as const)).default([]),
      source: sz.const('bundle'),
    })), sz.const(null)]).default(null).volatile(),
  })

  private readonly workerCatalog: WorkerCatalog
  private readonly memory?: MemoryRuntime
  private readonly declutter?: WeeklyMaintenance
  private createLead?: Context['sessionController']['create']
  private ready: Promise<void>
  private domain: DomainType | undefined
  private chain: Promise<unknown> = Promise.resolve()
  private readonly installed = new Map<string, Array<() => unknown>>()
  private presetConfigurations?: Map<string, Promise<void>>
  private readonly delivering = new Map<string, number>()
  private readonly deliveryRerun = new Set<string>()
  private readonly acceptedDeliveries = new Map<string, {
    payloadKey: string
    session: WeakRef<Agent['session']>
    messageId: string
    flushed: boolean
  }>()
  private readonly pendingTodoSteps = new Map<string, { taskId: string; steps: ProgressStep[]; execution: WorkerExecution }>()
  private readonly todoTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly workerExecutions = new Map<string, WorkerExecutions>()
  private readonly activeScheduleIds = new Map<string, Set<string>>()
  private bundledModules: CapabilityModule[] = []
  private bundleRefresh?: Promise<void>
  private cachedModules?: {
    documents?: ModuleDocument[]; legacy?: WorkerModules; bundled: CapabilityModule[]
    modules: ReturnType<typeof configuredModules>; worker: ReturnType<typeof commonWorkerAllowlist>
  }
  private scheduleSyncTimer: ReturnType<typeof setTimeout> | undefined
  private recoveryTimer: ReturnType<typeof setInterval> | undefined

  constructor(private readonly hostCtx: Context, private readonly configRefs?: OrchestratorConfigRefs) {
    super(hostCtx, 'orchestrator')
    // This bundle does not lower TC39 decorators. Register the same markers using the wire declarations.
    for (const { method } of TYPERT_REMOTE.descriptors) {
      Remote<OrchestratorService, [never], Promise<unknown>>(this[method], {
        kind: 'method', name: method, static: false, private: false, metadata: undefined,
        addInitializer: initialize => initialize.call(this),
        access: { has: target => method in target, get: target => target[method] },
      })
    }
    this.workerCatalog = new WorkerCatalog(configRefs?.workers)
    const profile = hostCtx.get('profileContext') as { dir: string } | undefined
    if (profile) this.declutter = new WeeklyMaintenance(hostCtx, profile.dir, 'declutter')
    this.memory = MemoryRuntime.create(hostCtx, () => configRefs?.memoryEnabled?.get() !== false, configRefs?.memoryDir)
    this.ready = this.start()
  }

  /** Business tools use this version before initiating a managed handoff. */
  get taskPauseProtocolVersion(): 1 { return 1 }

  /** Host-only checks for a specialist preset's policy. */
  admitsWorkerMessage(agent: Agent, messageId: WorkerExecution['messageId']): boolean {
    return this.workerExecutions.get(agent.session.id)?.admitsDispatch(messageId) === true
  }

  managedWorkerWorkspace(agent: Agent): string | undefined {
    const execution = this.workerExecutions.get(agent.session.id)?.active()
    if (!execution?.origin.taskId) return undefined
    const conversation = this.conversationByChild(agent.session.id)
    return conversation?.activeTaskId === execution.origin.taskId ? conversation.workspaceDir : undefined
  }

  async registerWorkerArtifactDelivery(exec: ToolRunContext, input: { path: string; deliveryId: string }) {
    if (!exec.agent) throw new Error('交付登记必须来自受管 Worker 工具调用')
    const sourceSessionId = String(exec.agent.session.id)
    const tracker = this.workerExecutions.get(sourceSessionId)
    const execution = tracker?.fromTool(exec)
    const conv = this.conversationByChild(sourceSessionId)
    if (!execution?.artifacts || !conv?.workspaceDir || !conv.activeTaskId
      || conv.activeTaskId !== execution.origin.taskId || execution.interactionsClosed) throw new Error('本轮任务无法登记交付')
    const { deliveryId } = input
    if (typeof deliveryId !== 'string' || !deliveryId || deliveryId.length > 180 || deliveryId.trim() !== deliveryId) {
      throw new Error('交付 ID 无效')
    }
    const path = relativePathSchema.parse(input.path)
    const identity = await inspectWorkerArtifact(conv.workspaceDir, path, exec.signal)
    this.requireWorkerExecution(sourceSessionId, execution, exec.signal)
    if (execution.interactionsClosed) throw new Error('本轮任务已经结算')
    const artifact = { ...identity, path, deliveryId, sourceSessionId, callId: exec.callId, rootCallId: exec.rootCallId }
    const previous = execution.artifacts.get(deliveryId)
    if (previous && JSON.stringify(previous.artifact) !== JSON.stringify(artifact)) throw new Error('交付 ID 已绑定到其他制品')
    if (!previous) execution.artifacts.set(deliveryId, { artifact, succeeded: false })
    return { taskId: conv.activeTaskId, executionId: execution.id, ...artifact }
  }

  admitsWorkerReport(agent: Agent, name: string, definition: ToolDefinition | undefined): boolean {
    return Boolean(this.workerExecutions.get(agent.session.id)?.active()?.origin.taskId)
      && definition?.name === name && isWorkerReportTool(definition)
  }

  /** 从 volatile 引用实时解析投递开关（设置页改动立即反映到下一次判定）。 */
  private deliveryToggles(): DeliveryToggles {
    const refs = this.configRefs
    const read = (ref?: ConfigRef<boolean>) => ref?.get() !== false
    return {
      completed: read(refs?.deliverOnCompleted),
      failed: read(refs?.deliverOnFailed),
      interrupted: read(refs?.deliverOnInterrupted),
    }
  }

  async [Service.init](): Promise<void> {
    await this.ready
  }

  private async start(): Promise<void> {
    const core = requireInteractionCore(this.hostCtx)
    const domain = await this.hostCtx.storageDomain.open(orchestratorDomain)
    this.domain = domain
    try {
      await this.memory?.start()
      await this.refreshBundleModules(false)
      await this.registerPresets()
      this.hostCtx.effect(() => {
        const guards = installLeadGuards(this.hostCtx, () => domain.table('bindings').get('lead')?.sessionId,
          (id, cwd) => (id === this.declutter?.sessionId && cwd === this.declutter.workspace)
            || (id === this.memory?.daydreamSessionId && this.memory.isDaydreamPath(cwd)))
        this.createLead = guards.createLead
        return guards.dispose
      }, 'orchestrator: fixed lead')
      this.hostCtx.effect(() => {
        const offStatuses = [[taskPausedEvent, taskPauseInput] as const,
          ...Object.entries(taskReportInputSchemas).map(([status, schema]) => [taskStatusEvent(status as TaskReportStatus), schema] as const),
        ].map(([event, schema]) => core.registerStatus(event, 1,
            payload => schema.safeParse(payload).error?.message))
        const offPreset = this.hostCtx.on('agent-preset/selected', sessionId => {
          const agent = this.hostCtx.agents.get(sessionId as SessionId)
          if (!agent) return
          const configure = this.conversationByChild(String(sessionId)) ? this.configureAgent(agent) : this.configurePreset(agent)
          void configure.catch(error => {
            this.hostCtx.logger.warn(`orchestrator: configure agent after preset selection failed: ${String(error)}`)
          })
        })
        const offCreated = this.hostCtx.on('agent/created', async ({ agent }) => {
          await this.configureAgent(agent).catch(error => {
            this.hostCtx.logger.warn(`orchestrator: configure agent failed: ${String(error)}`)
          })
        })
        const offDisposed = this.hostCtx.on('agent/disposed', ({ agent }) => {
          void this.resetInstalled(String(agent.session.id))
        })
        const offPresentation = this.hostCtx.on('session/event', (session, event) => {
          if (event.type !== 'deliverables/presented') return
          const boundary = this.hostCtx.agents.turnBoundaryOf(session)
          if (boundary.lastTurn !== event.data.turn || boundary.openTurnStartSeq === null) return
          void this.confirmWorkerPresentation(session, event, boundary.openTurnStartSeq).catch(error => {
            this.hostCtx.logger.warn(`orchestrator: artifact presentation failed: ${String(error)}`)
          })
        })
        const offReload = this.hostCtx.on('app-boot/config-reload', () => { void this.refreshBundleModules(true) })
        // 定时任务标记：schedule 服务每次提交变更（创建/更新/删除/投递）后广播，防抖后全量核对。
        const offScheduleChanged = (this.hostCtx.on as (name: string, listener: () => void) => () => void)
          .call(this.hostCtx, 'schedule/changed', () => this.queueScheduleMarkSync())
        // 归档准入：有进行中任务的受管子会话向平台瀑布上报活动，归档被拦截报错（与 dsh-schedule 同机制）。
        const offActivity = (this.hostCtx.on as (name: string, listener: (payload: { sessionId: string }, next: () => Promise<SessionActivityGroup[]>) => Promise<SessionActivityGroup[]>) => () => void)
          .call(this.hostCtx, 'workspace/session-activity', async ({ sessionId }, next) => {
            const rest = await next()
            const conv = this.conversationByChild(String(sessionId))
            const active = conv?.activeTaskId ? this.taskById(conv.activeTaskId) : undefined
            if (!conv || !active || isTerminal(active.status)) return rest
            const label = active.status === 'paused' ? '任务暂停' : '任务进行中'
            return [{ kind: 'orchestrator', items: [{ id: conv.id, label: `${label}：${active.subject}` }] }, ...rest]
          })
        const offRestore = (this.hostCtx.on as (event: string, handler: (request: { sessionId: SessionId }) => void) => () => void)
          .call(this.hostCtx, 'workspace/session-unarchiving', ({ sessionId }) => {
            if (this.conversationByChild(sessionId)?.archivedAt) throw new Error('司南已永久归档该子会话')
          })
        this.recoveryTimer = setInterval(() => { void this.recoverDeliveries() }, RECOVERY_INTERVAL_MS)
        this.recoveryTimer.unref()
        return async () => {
          offPreset()
          offCreated()
          offDisposed()
          offReload()
          offPresentation()
          offScheduleChanged()
          offActivity()
          offRestore()
          if (this.scheduleSyncTimer) clearTimeout(this.scheduleSyncTimer)
          if (this.recoveryTimer) clearInterval(this.recoveryTimer)
          for (const executions of this.workerExecutions.values()) executions.invalidate(new Error('编排服务已停止'))
          offStatuses.forEach(off => off())
          await Promise.allSettled(this.presetConfigurations?.values() ?? [])
          await Promise.allSettled([...this.installed.keys()].map(key => this.resetInstalled(key)))
          await this.chain.catch(() => undefined)
          await domain.close()
        }
      }, 'may-orchestrator:lifecycle')

      await this.recoverRuntimeState()
      this.memory?.startDaydream()
      this.declutter?.start()
      void this.recoverDeliveries()
      void this.syncScheduleMarks().catch(error => {
        this.hostCtx.logger.warn(`orchestrator: initial schedule mark sync failed: ${String(error)}`)
      })
    } catch (error) {
      await domain.close().catch(closeError => {
        this.hostCtx.logger.warn(`orchestrator: close storage after failed startup: ${String(closeError)}`)
      })
      throw error
    }
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work, work)
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  private requireDomain(): DomainType {
    if (!this.domain) throw new Error('orchestrator storage is not ready')
    return this.domain
  }

  private conversations() { return this.requireDomain().table('conversations') }
  private tasks() { return this.requireDomain().table('tasks') }
  private schedules() { return this.requireDomain().table('schedules') }

  /** 某会话的日程（创建时间序）。 */
  private schedulesOf(conversationId: string): ScheduleRecord[] {
    return [...this.schedules().entries()]
      .map(([, item]) => item)
      .filter(item => item.conversationId === conversationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  private canAccessSession(id: string) {
    return this.hostCtx.get('remoteAccess')?.allows({ kind: 'session', id: id as SessionId }) === true
  }

  private requireConversationAccess(parentSessionId: string, id: string) {
    const conv = this.conversationById(id)
    if (!conv || conv.parentSessionId !== parentSessionId
      || !this.canAccessSession(parentSessionId) || !this.canAccessSession(conv.childSessionId)) {
      throw new Error('无法访问该子会话')
    }
  }

  async snapshot({ parentSessionId }: SnapshotRequest): Promise<Snapshot> {
    await this.ready
    if (!this.canAccessSession(parentSessionId)) throw new Error('无法访问该主会话')
    const conversations: Snapshot['conversations'] = []
    const archived = new Map<string, NonNullable<Snapshot['archivedSources']>[number]>()
    for (const [, conv] of this.conversations().entries()) {
      if (conv.parentSessionId !== parentSessionId || !this.canAccessSession(conv.childSessionId)) continue
      const { id, title, workspaceDir, childSessionId } = conv
      if (conv.archivedAt) {
        archived.set(id, { id, title, workspaceDir, childSessionId, parentSessionId, messageIds: [] })
      } else {
        conversations.push({ ...conv, hasActiveSchedule: Boolean(this.activeScheduleIds.get(childSessionId)?.size) })
      }
    }
    conversations.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const byId = new Map(conversations.map(conv => [conv.id, conv]))
    const tasks: Snapshot['tasks'] = []
    for (const [, task] of this.tasks().entries()) {
      if (task.parentSessionId !== parentSessionId) continue
      const conv = byId.get(task.conversationId)
      if (!conv) {
        if (task.delivery?.state === 'delivered') archived.get(task.conversationId)?.messageIds.push(task.delivery.messageId)
        continue
      }
      const active = this.activeScheduleIds.get(conv.childSessionId)
      const { settlement: _receipt, questionRequestId: _legacyRequestId, pauseSource, ...record } = task
      tasks.push({ ...record, ...(task.status === 'paused' && pauseSource?.requestId && { pauseRequestId: pauseSource.requestId }),
        hasActiveSchedule: task.scheduleIds.some(id => active?.has(id)) })
    }
    tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const schedules: Snapshot['schedules'] = []
    for (const [, item] of this.schedules().entries()) {
      if (item.parentSessionId !== parentSessionId) continue
      const source = byId.get(item.conversationId) ?? archived.get(item.conversationId)
      if (source) schedules.push({ ...item, conversationTitle: source.title })
    }
    schedules.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const linked = new Set(schedules.map(item => item.conversationId))
    const archivedSources = [...archived.values()].filter(source => source.messageIds.length || linked.has(source.id))
    return { conversations, tasks, schedules, ...(archivedSources.length && { archivedSources }) }
  }

  /** 冷启动只查已有绑定，读取左栏绝不创建或认领会话。 */
  async leadBinding(_request: LeadBindingRequest) {
    await this.ready
    const id = this.requireDomain().table('bindings').get('lead')?.sessionId
    return { sessionId: id && accessibleLeadWorkspace(this.hostCtx, id as SessionId) ? id : null }
  }

  /** 首次进入时只认领工作区内的根会话，后续导航不随最近访问的工作区变化。 */
  async openLead(_request: OpenLeadRequest): Promise<{ sessionId: string }> {
    await this.ready
    return this.serialize(async () => {
      const bindings = this.requireDomain().table('bindings')
      const bound = bindings.get('lead')?.sessionId
      const sessionId = await resolveLeadSession(this.hostCtx, bound,
        () => new Set([...this.conversations().entries()].map(([, c]) => c.parentSessionId)),
        [this.declutter?.sessionId, this.memory?.daydreamSessionId], this.createLead)
      if (sessionId !== bound) {
        await bindings.put('lead', { sessionId })
        this.emitChanged()
      }
      return { sessionId }
    })
  }

  /** 看板用户画勾/取消画勾日程（会话页与日程页同一入口）；持久化并驱动看板刷新。 */
  async setScheduleStatus(request: SetScheduleStatusRequest): Promise<{ ok: true }> {
    await this.ready
    await this.serialize(async () => {
      const item = this.schedules().get(request.scheduleId)
      if (!item || item.status === 'cancelled') throw new Error('日程不存在或已作废')
      this.requireConversationAccess(item.parentSessionId, item.conversationId)
      const now = timestamp()
      await this.schedules().put(item.id, {
        ...item,
        status: request.status,
        completedBy: request.status === 'done' ? 'user' as const : undefined,
        updatedAt: now,
      })
      this.emitChanged()
      return
    })
    return { ok: true as const }
  }

  private conversationById(id: string): ConversationRecord | undefined {
    return this.conversations().get(id)
  }

  private conversationByChild(childSessionId: string): ConversationRecord | undefined {
    for (const [, conv] of this.conversations().entries()) {
      if (conv.childSessionId === childSessionId) return conv
    }
    return undefined
  }

  private taskById(id: string): TaskRecord | undefined {
    return this.tasks().get(id)
  }

  private emitChanged(): void {
    try {
      ;(this.hostCtx as any).emit('commands/change')
    } catch (error) {
      this.hostCtx.logger.warn(`orchestrator: changed event failed: ${String(error)}`)
    }
  }

  private async putPair(conv: ConversationRecord, task?: TaskRecord): Promise<void> {
    // Write the task before the conversation that references it so a crash cannot leave activeTaskId dangling.
    if (task) await this.tasks().put(task.id, task)
    await this.conversations().put(conv.id, conv)
    this.emitChanged()
  }

  private async registerPresets(): Promise<void> {
    const disposers: Array<() => Promise<void>> = []
    this.hostCtx.effect(() => () => Promise.allSettled(disposers.map(dispose => dispose())))
    for (const definition of buildPresetDefinitions()) {
      disposers.push(await this.hostCtx.agentPresets.register(definition))
    }
  }

  private composedPreset(agent: Agent): string | undefined {
    try { return this.hostCtx.agentPresets.composedPreset(agent.ctx) }
    catch { return undefined }
  }

  private isDeclutter(scope?: ScopeKey): boolean {
    return !!this.declutter && (scope as Agent | undefined)?.session?.header?.cwd === this.declutter.workspace
  }

  private isLead(agent: Agent): boolean {
    return delegationDepthOf(agent) === 0 && this.composedPreset(agent) === LEAD_PRESET && !this.isDeclutter(agent) && !this.memory?.isDaydreamWorkspace(agent.session)
  }

  private isWorkerPreset(agent: Agent): boolean {
    const preset = this.composedPreset(agent)
    return preset === WORKER_PRESET || delegationDepthOf(agent) === 0 && this.workerCatalog.hasPreset(preset)
  }

  private async configureAgent(agent: Agent): Promise<void> {
    await this.ready
    const key = String(agent.session.id)
    const conv = this.conversationByChild(key)
    if (conv) {
      await this.configureWorker(agent)
      return
    }
    if (this.composedPreset(agent) === LEAD_PRESET || this.isWorkerPreset(agent)
      || this.installed.has(key) || this.presetConfigurations?.has(key)) {
      await this.configurePreset(agent)
    }
  }

  private async resetInstalled(key: string): Promise<void> {
    const timer = this.todoTimers.get(key)
    if (timer) {
      clearTimeout(timer)
      this.todoTimers.delete(key)
    }
    this.pendingTodoSteps.delete(key)
    const disposers = this.installed.get(key) ?? []
    this.installed.delete(key)
    const results = await Promise.allSettled(disposers.map(async dispose => dispose()))
    for (const result of results) {
      if (result.status === 'rejected') {
        this.hostCtx.logger.warn(`orchestrator: agent scope teardown failed: ${String(result.reason)}`)
      }
    }
  }

  private keep(agent: Agent, disposer: () => unknown): void {
    const key = String(agent.session.id)
    const list = this.installed.get(key) ?? []
    list.push(disposer)
    this.installed.set(key, list)
  }

  private refreshBundleModules(reloaded: boolean): Promise<void> {
    this.bundleRefresh = (this.bundleRefresh ?? Promise.resolve()).then(async () => {
      const modules = await discoverBundleModules(this.hostCtx, reloaded).catch(error => {
        this.hostCtx.logger.warn(`orchestrator: cannot discover capability modules: ${String(error)}`)
        return []
      })
      const offered = modules.filter(module => module.name !== legacyMemoryPackage)
      if (JSON.stringify(offered) === JSON.stringify(this.bundledModules)) return
      this.bundledModules = offered
      this.hostCtx.emit('orchestrator/bundle-modules-changed')
      if (reloaded) this.hostCtx.emit('commands/change')
    })
    return this.bundleRefresh
  }

  private moduleConfig() {
    const documents = this.configRefs?.capabilityModules?.get() ?? undefined
    const legacy = documents === undefined ? this.configRefs?.workerModules?.get() : undefined
    const bundled = this.bundledModules
    if (!this.cachedModules || this.cachedModules.documents !== documents || this.cachedModules.legacy !== legacy || this.cachedModules.bundled !== bundled) {
      const saved = configuredModules(documents, legacy).filter(({ module, source }) => module.name !== legacyMemoryPackage
        && (source !== 'bundle' || bundled?.some(item => item.name === module.name)))
      const modules = withBundleModules(saved, bundled)
      this.cachedModules = { documents, legacy, bundled, modules, worker: commonWorkerAllowlist(moduleTargets(modules, 'worker')) }
    }
    return this.cachedModules
  }

  admitsPresetTool(role: ModuleRole, tool: ToolDefinition, scope?: ScopeKey): boolean {
    const { name } = tool
    if (role === 'lead' && this.isDeclutter(scope)) return name === archiveToolName
    if (role === 'lead' && this.isDaydreamScope(scope)) return this.memory?.available() === true && daydreamTools.has(name)
    if (name === memoryReadToolName) return this.memory?.available() === true
    if (role === 'worker') return permitsCommonWorkerTool(this.moduleConfig().worker, name, tool)
    if (isMemoryWrite(name)) return this.memory?.available() === true
    if (name === 'skill' && this.memory?.available()) return true
    if ((name !== 'skill' && leadModuleNativeTools.has(name)) || name === 'orchestrator_dispatch' || name === 'orchestrator_get' || name === archiveToolName) return true
    return moduleTargets(this.moduleConfig().modules, 'lead').some(target =>
      name === 'skill' ? target.skills.length > 0 : target.tools.includes(name))
  }

  async checkWorkerTools(request: CheckWorkerToolsRequest): Promise<CheckWorkerToolsResult> {
    const { tools, target } = checkWorkerToolsRequestSchema.parse(request)
    if (!tools.length) return { missing: [] }
    const registry = this.hostCtx.get('tools')
    if (!registry) throw new Error('工具注册表暂不可用')
    await this.ready
    const worker = target === 'worker'
    await using scope = await this.hostCtx.agentPresets.acquireScope(worker ? WORKER_PRESET : LEAD_PRESET)
    const native = worker ? new Set(commonWorkerToolNames) : leadModuleNativeTools
    const available = new Set<string>(worker ? commonWorkerCoreTools : ['request_user_input'])
    for (const { name } of registry.getAll(scope.key)) {
      if (worker || native.has(name)) available.add(name)
    }
    const candidates = [...new Set(tools)].filter(name => !available.has(name))
    if (!candidates.length) return { missing: [] }
    await using standard = await acquireStandardScope(this.hostCtx)
    return { missing: candidates.filter(name => native.has(name) || !standard || !registry.get(name, standard.key)) }
  }

  async capabilityCatalog(request: CapabilityCatalogRequest): Promise<CapabilityCatalog> {
    capabilityCatalogRequestSchema.parse(request)
    await this.ready
    await this.bundleRefresh
    const modules = this.bundledModules ?? []
    await using standard = await acquireStandardScope(this.hostCtx)
    if (!standard) return { tools: [], skills: [], modules }
    const tools = this.hostCtx.get('tools')
    const skills = this.hostCtx.get('skills') as SkillRegistry | undefined
    const lookup = { scope: standard.key }
    const snapshot = await skills?.snapshot(lookup)
    return {
      tools: (tools?.getAll(standard.key) ?? []).map(tool => tool.name)
        .filter(name => name !== memoryReadToolName && capabilityToolName.test(name)).sort(),
      skills: (snapshot?.skills ?? []).filter(skill => skill.invocation.modelInvocable && skill.name !== memorySkillName
        && skill.provider !== evolvedSkillProvider).map(skill => skill.name).sort(),
      modules,
    }
  }

  workerSkills() {
    const core = requireInteractionCore(this.hostCtx)
    return this.moduleSkills(() => this.moduleConfig().worker.skills, { ...core.genui, provider: '@cmjt/dsh-interaction-core' })
  }

  leadSkills() {
    return this.moduleSkills(options => this.isDeclutter(options?.scope) || this.isDaydreamScope(options?.scope) ? new Set()
      : new Set(moduleTargets(this.moduleConfig().modules, 'lead').flatMap(target => target.skills)))
  }

  private isDaydreamScope(scope?: ScopeKey): boolean {
    return this.memory?.isDaydreamWorkspace((scope as { session?: Agent['session'] } | undefined)?.session) === true
  }

  private moduleSkills(names: (options?: SkillLookup) => ReadonlySet<string>, builtin?: NonNullable<Awaited<ReturnType<SkillRegistry['get']>>>) {
    return filteredModuleSkills(
      () => this.hostCtx.get('skills') as SkillRegistry | undefined,
      options => new Set([...names(options)].filter(name => name !== memorySkillName)), () => acquireStandardScope(this.hostCtx),
      () => [...(builtin ? [builtin] : []), ...(this.memory?.skills() ?? [])], this.memory?.evolvedSkills)
  }

  /** 只呈现通用执行已启用且能力齐备的模块描述。 */
  private async discoverWorkerModuleDescriptions(): Promise<string[]> {
    try {
      const candidates = this.moduleConfig().modules.flatMap(({ module, enabled }) => {
        const target = module.targets.worker
        const description = module.description.trim().replace(/\s+/gu, ' ')
        return description && target && enabled.includes('worker') && (target.tools.length || target.skills.length)
          ? [{ description, target }] : []
      })
      if (!candidates.length) return []
      const tools = this.hostCtx.get('tools')
      if (!tools) return []
      await using scope = await this.hostCtx.agentPresets.acquireScope(WORKER_PRESET)
      const visible = new Set<string>(commonWorkerCoreTools)
      for (const { name } of tools.getAll(scope.key)) visible.add(name)
      const missing = new Set(candidates.flatMap(({ target }) => target.tools)
        .filter(name => !visible.has(name) && !commonWorkerToolNames.includes(name)))
      await using standard = missing.size ? await acquireStandardScope(this.hostCtx) : undefined
      if (standard) for (const name of missing) {
        if (tools.get(name, standard.key)) visible.add(name)
      }
      const skills = visible.has('skill') && candidates.some(({ target }) => target.skills.length)
        ? await this.workerSkills().list({ scope: scope.key }) : []
      const admittedSkills = new Set(skills.filter(skill => skill.invocation.modelInvocable).map(skill => skill.name))
      return [...new Set(candidates.filter(({ target }) => target.tools.every(name => visible.has(name))
        && target.skills.every(name => admittedSkills.has(name))).map(({ description }) => description))]
    } catch (error) {
      this.hostCtx.logger.warn(`orchestrator: worker module description discovery failed: ${String(error)}`)
      return []
    }
  }

  private async configurePreset(agent: Agent): Promise<void> {
    const key = String(agent.session.id)
    const pending = this.presetConfigurations ??= new Map()
    // The selection event must update scope registrations before RC1 resolves the first turn's tools.
    if (!this.isLead(agent)) {
      pending.delete(key)
      const teardown = this.resetInstalled(key)
      try {
        const preset = this.composedPreset(agent)
        if (preset === WORKER_PRESET) await this.configureCommonWorker(agent)
        else if (preset === LEAD_PRESET && (this.isDeclutter(agent) || this.memory?.isDaydreamWorkspace(agent.session))) {
          this.configureMaintenance(agent)
        }
        else {
          if (this.isWorkerPreset(agent)) this.registerWorkerGenui(agent)
          installSkillHistoryPolicy(this.hostCtx, agent, undefined, dispose => this.keep(agent, dispose))
        }
      }
      finally { await teardown }
      return
    }
    const previous = pending.get(key)
    const install = async () => { if (this.isLead(agent)) await this.installLead(agent) }
    const run = previous ? previous.catch(() => undefined).then(install) : install()
    pending.set(key, run)
    try { await run }
    finally { if (pending.get(key) === run) pending.delete(key) }
  }

  private configureMaintenance(agent: Agent): void {
    const keep = (dispose: () => unknown) => this.keep(agent, dispose)
    installPromptPolicy(agent, keep)
    installSkillHistoryPolicy(this.hostCtx, agent, () => this.presetSkills(agent), keep)
    keep(agent.ctx.on('system-prompt/assemble', async (_assembly, { scope }, next) => {
      const assembly = await next()
      if (scope !== agent) return assembly
      return { ...assembly, sections: assembly.sections.filter(section => section.name !== PERSONA_PREFIX_SECTION) }
    }))
    if (this.declutter && this.isDeclutter(agent)) {
      mountDeclutter(agent, this.declutter, keep, () => this.archiveReview(),
        (ids, review, signal) => this.archiveBatch(review.parentSessionId, ids, review, signal))
    } else this.memory?.mount(agent.ctx, 'daydream', keep, agent)
  }

  private async installLead(agent: Agent): Promise<void> {
    const key = String(agent.session.id)
    const scoped = agent.ctx
    let configured = false
    // 先建立闸门和空掩码，装配期间不能推理或暴露继承工具。
    const gate = scoped.on('llm/stream', async function* (options, next) {
      if (options.sessionId === agent.session.id && !configured) throw new Error('Lead 工具策略尚未就绪，请重新装配会话')
      yield* next()
    })
    let lockdown: () => unknown
    try { lockdown = scoped.tools.restrict({ allow: [] }) }
    catch (error) { this.keep(agent, gate); throw error }
    const teardown = this.resetInstalled(key)
    this.keep(agent, gate)
    this.keep(agent, lockdown)
    const isCurrent = () => this.isLead(agent) && this.installed.get(key)?.includes(lockdown) === true
    const availableWorkers = () => this.workerCatalog.available(() => this.hostCtx.agentPresets.list())
    const keep = (dispose: () => unknown) => this.keep(agent, dispose)
    installPromptPolicy(agent, keep)
    keep(scoped.systemPrompt.section({
      name: capabilitySection, order: 609, interpolate: false, text: '',
    }))
    keep(scoped.on('system-prompt/assemble', async (_assembly, { scope }, next) => {
      const assembly = await next()
      if (scope !== agent) return assembly
      const [workers, descriptions] = await Promise.all([availableWorkers(), this.discoverWorkerModuleDescriptions()])
      const memoryEnabled = this.memory?.available() === true
      return { ...assembly, sections: assembly.sections.map(section => {
        if (section.name === capabilitySection) return { ...section, text: renderWorkerCapabilities(descriptions, workers) }
        if (section.name === PERSONA_PREFIX_SECTION && memoryEnabled) return { ...section, text: LEAD_PROMPT_WITH_MEMORY }
        return section
      }) }
    }, { prepend: true }))
    this.keep(agent, scoped.systemPrompt.context({
      name: 'orchestrator:roster',
      order: 610,
      required: true,
      text: () => this.renderRoster(String(agent.session.id)),
      interpolate: false,
    }))
    const routing = new AgentToolRegistry()
    const definitions = this.leadTools(agent)
    for (const tool of definitions) routing.register(tool)
    routing.set(agent, definitions.map(tool => tool.name))
    keep(scoped.tools.include(routing))
    this.registerInputTool(agent)
    this.memory?.mount(scoped, 'lead', keep, agent)
    const extensions = this.installLeadModuleCapabilities(agent)
    const policy = installLeadToolPolicy(agent, message => this.hostCtx.logger.warn(message), isCurrent,
      this.presetSkills(agent) !== undefined, this.memory !== undefined)
    const release = typeof policy === 'function' ? policy : await policy
    if (release && isCurrent()) {
      this.keep(agent, release)
      lockdown()
      configured = true
    } else release?.()
    await Promise.all([teardown, extensions])
  }

  private registerInputTool(agent: Agent): void {
    const core = requireInteractionCore(this.hostCtx)
    this.keep(agent, agent.ctx.tools.register(core.createRequestUserInput({
      timeoutMs: null,
      workspaceRoot: exec => exec.agent === agent ? agent.session.header.cwd : undefined,
    })))
  }

  private async configureCommonWorker(agent: Agent): Promise<void> {
    let ready = false
    this.keep(agent, agent.ctx.on('llm/stream', async function* (options, next) {
      if (!ready && options.sessionId === agent.session.id) throw new Error('通用执行的能力白名单尚未就绪')
      yield* next()
    }))
    this.registerInputTool(agent)
    const core = requireInteractionCore(this.hostCtx)
    this.keep(agent, agent.ctx.tools.register(core.createUi))
    const keep = (dispose: () => unknown) => this.keep(agent, dispose)
    installPromptPolicy(agent, keep)
    this.memory?.mount(agent.ctx, 'worker', keep, agent)
    installCommonWorkerPolicy(this.hostCtx, agent, () => this.moduleConfig().worker, () => this.presetSkills(agent), keep,
      () => this.memory?.available() === true)
    registerModuleContext(this.hostCtx, agent, () => moduleTargets(this.moduleConfig().modules, 'worker'),
      () => this.presetSkills(agent), keep)
    await installStandardTools(this.hostCtx, agent, () => this.moduleConfig().worker.tools, keep)
    ready = true
  }

  private installLeadModuleCapabilities(agent: Agent): Promise<void> {
    const keep = (dispose: () => unknown) => this.keep(agent, dispose)
    const targets = () => moduleTargets(this.moduleConfig().modules, 'lead')
    const skills = () => this.presetSkills(agent)
    registerModuleContext(this.hostCtx, agent, targets, skills, keep)
    installSkillHistoryPolicy(this.hostCtx, agent, skills, keep)
    return installStandardTools(this.hostCtx, agent, () => new Set(targets().flatMap(target => target.tools)), keep, leadModuleNativeTools, false)
  }

  private presetSkills(agent: Agent): SkillRegistry | undefined {
    const presets = this.hostCtx.agentPresets as { serviceFor?(agent: Agent, name: 'skills'): SkillRegistry | undefined }
    return presets.serviceFor?.(agent, 'skills')
  }

  private registerWorkerGenui(agent: Agent): void {
    const scoped = agent.ctx
    const keep = (dispose: () => unknown) => this.keep(agent, dispose)
    const name = 'interaction:genui'
    keep(scoped.systemPrompt.context({ name, order: 0, text: '' }))
    keep(scoped.on('system-prompt/assemble', async (_assembly, { scope }, next) => {
      const assembly = await next()
      return scope === agent ? { ...assembly, contexts: assembly.contexts.filter(section => section.name !== name) } : assembly
    }, { prepend: true }))
    // An isolated skill registry owns both discovery and loading for its preset.
    const core = requireInteractionCore(this.hostCtx)
    if (this.presetSkills(agent)) return
    const skills = scoped.get('skills') as {
      register(skill: typeof core.genui & { provider: string }): () => void
    } | undefined
    if (typeof skills?.register === 'function') this.keep(agent, skills.register({ ...core.genui, provider: 'dsh-orchestrator' }))
    const localSkill = scoped.tools.get('skill', agent) ? undefined : defineTool({
      name: 'skill',
      description: '加载 genui 技能，了解何时生成交互界面以及 create_ui 的组件格式。',
      parameters: { name: { type: 'string', enum: [core.genui.name], required: true } },
      output: { schema: { type: 'string' }, render: (_args, content) => [{ type: 'text', text: content }] },
      execute: async () => core.genui.content,
    })
    if (localSkill) this.keep(agent, scoped.tools.register(localSkill))
    if (scoped.tools.get(core.createUi.name, agent) !== core.createUi) this.keep(agent, scoped.tools.register(core.createUi))
  }

  /** 全局工具可能晚注册；按变化刷新 agent 限制，作用域自身变动不重复挂载。 */
  private watchToolPolicy(agent: Agent, select: (names: string[]) => string[]): void {
    let signature = ''
    let updating = false
    let release: (() => unknown) | undefined
    const refresh = () => {
      if (updating) return
      const names = [...new Set(this.hostCtx.get('tools')!.getAll().map(schema => schema.name))]
      const deny = select(names)
      const next = JSON.stringify(deny.sort())
      if (next === signature) return
      updating = true
      try {
        const replacement = deny.length > 0 ? agent.ctx.tools.restrict({ deny }) : undefined
        release?.()
        release = replacement
        signature = next
      } finally { updating = false }
    }
    refresh()
    this.keep(agent, this.hostCtx.on('tools/change', refresh))
    this.keep(agent, () => { updating = true; return release?.() })
  }

  private assertWorkerPreset(agent: Agent, binding: WorkerBinding): void {
    if (delegationDepthOf(agent) !== 0 || agent.session.header.agentPreset !== binding.preset
      || this.composedPreset(agent) !== binding.preset) {
      throw new Error(`Worker ${binding.type} 的会话预设与绑定不匹配：${binding.preset}`)
    }
  }

  private async configureWorker(agent: Agent): Promise<void> {
    const childSessionId = String(agent.session.id)
    const reopening = !this.workerExecutions.has(childSessionId)
    await this.resetInstalled(childSessionId)
    const conv = this.conversationByChild(childSessionId)
    let binding: WorkerBinding
    try {
      if (!conv) throw new Error('Worker 会话记录不存在')
      if (conv.archivedAt) throw new Error('该子会话已归档')
      if (reopening) discardRecoveredDispatches(agent.inbox)
      binding = await this.workerCatalog.resolve(id => this.hostCtx.agentPresets.resolve(id), undefined, conv)
      this.assertWorkerPreset(agent, binding)
    } catch (error) {
      this.keep(agent, agent.ctx.on('llm/stream', async function* (options, next) {
        if (options.sessionId === agent.session.id) throw error
        yield* next()
      }))
      throw error
    }
    if (binding.type === COMMON_WORKER) {
      try {
        const presets = this.hostCtx.get?.('permissionPresets') as { set(session: unknown, name: string): void } | undefined
        const policy = this.hostCtx.get?.('sandboxPolicy') as { overrideOf(session: Agent['session']): string | undefined } | undefined
        if (!presets) this.hostCtx.logger.warn('orchestrator: permissionPresets service unavailable; worker stays on default preset')
        else if (!policy?.overrideOf(agent.session)) presets.set(agent.session, 'danger-full-access')
      } catch (error) {
        this.hostCtx.logger.warn(`orchestrator: worker permission preset unavailable: ${String(error)}`)
      }
    }

    const scoped = agent.ctx
    if (binding.type === COMMON_WORKER) await this.configureCommonWorker(agent)
    else {
      try {
        this.watchToolPolicy(agent, names => names.filter(name => isWorkerToolForbidden(name) !== undefined))
      } catch (error) {
        this.hostCtx.logger.warn(`orchestrator: worker tool restrict failed, fallback to guard: ${String(error)}`)
      }
      this.keep(agent, scoped.tools.guard(exec => isWorkerToolForbidden(exec.name)))
      this.registerWorkerGenui(agent)
      installSkillHistoryPolicy(this.hostCtx, agent, undefined, dispose => this.keep(agent, dispose))
    }
    const executions = new WorkerExecutions(
      rootCallId => revokeWorkerInteraction(this.hostCtx, childSessionId, rootCallId),
      messageId => {
        try { agent.inbox.remove(messageId) }
        catch (error) { this.hostCtx.logger.warn(`orchestrator: remove revoked dispatch from inbox failed: ${String(error)}`) }
      },
    )
    this.workerExecutions.set(childSessionId, executions)
    this.keep(agent, () => {
      executions.invalidate(new Error('Worker 会话已卸载'))
      this.workerExecutions.delete(childSessionId)
    })
    this.keep(agent, scoped.on('agent/inbox/claimed', ({ agent: owner, message, turn }) => {
      if (owner !== agent) return
      const userTask = message.source.kind === 'user'
        ? this.workerContinuation(childSessionId, executions) ?? (binding.type === COMMON_WORKER ? { taskId: createId('task') } : undefined)
        : undefined
      executions.claim(message, turn, timestamp(), userTask)
    }))
    this.keep(agent, scoped.on('agent/pre-step', async ({ agent: owner, turn, step }, next) => {
      const continuation = owner === agent && step === 1 ? executions.continuation(turn) : undefined
      const decision = await next()
      if (owner !== agent || decision.kind !== 'enter') return decision
      if (continuation) {
        await executions.endingPause?.commit
        const resume = this.workerContinuation(childSessionId, executions)
        if (executions.active() !== continuation || resume?.source.eventId !== continuation.userInput?.resumeFrom
          || resume?.taskId !== continuation.origin.taskId
          || !decision.messages.some(message => message.id === continuation.messageId && message.source.kind === 'user')) {
          return { kind: 'reject' }
        }
      }
      const messages = decision.messages.filter(message => message.source.kind !== 'orchestrator' || executions.admitsDispatch(message.id))
      if (messages.length === decision.messages.length) return decision
      const hasInput = messages.some(message => (message.source.kind as string) !== 'runtime-context')
      return { ...decision, messages: step === 1 && !hasInput ? [] : messages }
    }))
    this.keep(agent, scoped.on('agent/inbox/discarded', ({ agent: owner, message }) => {
      if (owner !== agent) return
      const taskId = executions.discard(message.id)
      if (taskId) void this.settleWorkerTurn(childSessionId, 'manual_stop', taskId).catch(error => {
        this.hostCtx.logger.warn(`orchestrator: worker inbox discard handler failed: ${String(error)}`)
      })
    }))
    this.keep(agent, scoped.on('session/event', (session, event) => {
      if (session === agent.session) this.onWorkerSessionEvent(childSessionId, event)
    }))
    // RC1 的流式事件由共享 LlmRuntime 发出，Agent scope 不会过滤其他会话的请求。
    this.keep(agent, scoped.on('llm/stream', async function* (options, next) {
      if (options.sessionId === agent.session.id) {
        const execution = executions.active()
        if (execution?.origin.taskId && !execution.entered) throw new Error('派发消息未进入当前 Worker 轮次')
        if (execution?.resumeCommit) {
          await execution.resumeCommit
          execution.controller.signal.throwIfAborted()
        }
      }
      yield* next()
    }))
    this.keep(agent, scoped.on('tools/execute', async (exec, next) => {
      if (exec.agent !== agent || !executions.bind(exec)) return next()
      try { return await next() }
      finally { executions.release(exec.token) }
    }))
    this.keep(agent, scoped.on('tools/result', (exec, result) => {
      if (exec.agent !== agent) return
      const execution = executions.active()
      if (execution?.entered && execution.origin.taskId && !result.isError && result.concludesTurn && !isWorkerReportTool(exec.definition)
        && !exec.signal.aborted && exec.callId === exec.rootCallId && execution.rootCalls.has(exec.callId)) {
        const queued = [...agent.inbox.nextTurn, ...agent.inbox.nextStep]
          .filter(message => message.source.kind === 'user').map(message => message.id)
        const concludingCalls = execution.concludingCalls ??= new Map()
        concludingCalls.set(exec.callId, queued)
      }
      for (const [id, registration] of execution?.artifacts ?? []) {
        if (registration.artifact.callId !== exec.callId || registration.artifact.rootCallId !== exec.rootCallId) continue
        if (result.isError) execution.artifacts.delete(id)
        else registration.succeeded = true
      }
      if (exec.name === 'task_completed' && isWorkerReportTool(exec.definition) && !result.isError
        && !exec.signal.aborted && execution?.entered && execution.rootCalls.has(exec.rootCallId)) {
        const files = execution.completedFiles?.filter(path => !execution.presentedFiles?.has(path))
        if (files?.length) agent.session.append('deliverables/presented', {
          turn: execution.turn, callId: exec.callId, files: files.map(path => ({ path })),
        })
      }
      if (exec.name !== 'schedule_create') return
      void this.bindScheduleCreateResult(childSessionId, exec, result).catch(error => {
        this.hostCtx.logger.warn(`orchestrator: bind schedule_create result failed: ${String(error)}`)
      })
    }))
    const core = requireInteractionCore(this.hostCtx)
    this.keep(agent, core.subscribe(childSessionId, () => {
      void this.syncWorkerQuestions(childSessionId, executions).catch(error => {
        this.hostCtx.logger.warn(`orchestrator: project Core questions for ${childSessionId} failed: ${String(error)}`)
      })
    }))
    registerWorkerTools(agent, executions,
      (status, args, execution, exec) => this.reportFromWorker(status, args, childSessionId, execution, exec),
      (args, execution, exec) => this.todoFromWorker(args, childSessionId, execution, exec.signal),
      dispose => this.keep(agent, dispose), binding.taskTodo === true, binding.type !== COMMON_WORKER)
  }

  private requireWorkerExecution(childSessionId: string, execution: WorkerExecution, signal?: AbortSignal): void {
    signal?.throwIfAborted()
    if (!execution?.origin.taskId || !this.workerExecutions.get(childSessionId)?.isLive(execution)) throw new Error('Worker 轮次已结束或失效')
  }

  /** 定时轮次只在消息来源能唯一定位任务时关联原生进展或日程。 */
  private executionTaskId(conv: ConversationRecord, execution: WorkerExecution): string | undefined {
    const { taskId, schedule } = execution.origin
    if (!schedule) return taskId
    const candidates = this.scheduleTasks(conv, schedule.scheduleIds)
    return candidates.length === 1 ? candidates[0].id : undefined
  }

  private scheduleTasks(conv: ConversationRecord, scheduleIds: readonly string[]): TaskRecord[] {
    const ids = new Set(scheduleIds)
    return this.tasksOf(conv.id).filter(item => item.scheduleIds.some(id => ids.has(id)))
  }

  private queueTodoProgress(childSessionId: string, rawTodos: unknown, execution: WorkerExecution): void {
    const conv = this.conversationByChild(childSessionId)
    const taskId = conv ? this.executionTaskId(conv, execution) : undefined
    if (!conv || !taskId) return
    const steps = normalizeProgressSteps(rawTodos)
    execution.progressSteps = steps
    this.pendingTodoSteps.set(childSessionId, { taskId, steps, execution })
    const existing = this.todoTimers.get(childSessionId)
    if (existing) clearTimeout(existing)
    // todo_write 是整表覆盖，短时间内可能连续触发；合并后写入并立刻通知看板刷新。
    const timer = setTimeout(() => { void this.flushTodoProgress(childSessionId) }, TODO_FLUSH_DELAY_MS)
    timer.unref()
    this.todoTimers.set(childSessionId, timer)
  }

  private async flushTodoProgress(childSessionId: string): Promise<void> {
    clearTimeout(this.todoTimers.get(childSessionId))
    this.todoTimers.delete(childSessionId)
    const pending = this.pendingTodoSteps.get(childSessionId)
    this.pendingTodoSteps.delete(childSessionId)
    if (!pending) return
    await this.serialize(async () => {
      const conv = this.conversationByChild(childSessionId)
      if (!conv || !this.workerExecutions.get(childSessionId)?.isLive(pending.execution)) return
      if (this.executionTaskId(conv, pending.execution) !== pending.taskId) return
      const task = this.taskById(pending.taskId)
      if (!task || !isActiveTask(task.status)) return
      const unchanged = JSON.stringify(task.progressSteps ?? []) === JSON.stringify(pending.steps)
      if (unchanged) return
      const now = timestamp()
      const nextTask: TaskRecord = {
        ...task,
        revision: task.revision + 1,
        updatedAt: now,
        status: task.status === 'queued' ? 'running' : task.status,
        startedAt: task.startedAt ?? now,
        progressSteps: pending.steps,
      }
      await this.tasks().put(task.id, nextTask)
      this.emitChanged()
    }).catch(error => {
      this.hostCtx.logger.warn(`orchestrator: sync todo/write failed: ${String(error)}`)
    })
  }

  /** 当前 Lead 的会话候选，供 roster 及真人消息的首次推理前路由复用。 */
  private conversationCandidates(parentSessionId: string) {
    return [...this.conversations().entries()]
      .map(([, conv]) => conv)
      .filter(conv => conv.parentSessionId === parentSessionId && !conv.archivedAt)
      .map(conv => {
        const active = conv.activeTaskId ? this.taskById(conv.activeTaskId) : undefined
        const last = conv.lastTaskId ? this.taskById(conv.lastTaskId) : undefined
        const taskUpdatedAt = (active ?? last)?.updatedAt
        const updatedAt = taskUpdatedAt && taskUpdatedAt > conv.updatedAt ? taskUpdatedAt : conv.updatedAt
        return {
          id: conv.id, title: conv.title, type: conv.type, state: conv.state, updatedAt,
          summary: rosterTaskSegment(active, last),
        }
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
  }

  private renderRoster(parentSessionId: string): string {
    const candidates = this.conversationCandidates(parentSessionId)
    if (candidates.length === 0) return 'Orchestrator roster: empty.'
    const lines = candidates.map(conv => {
      const schedules = this.schedulesOf(conv.id)
      const pending = schedules.filter(schedule => schedule.status === 'pending')
      const todoSegment = schedules.length === 0
        ? ''
        : pending.length > 0
          ? `｜待办/日程 ${pending.length} 项待处理：${pending.slice(0, 3).map(schedule => schedule.title).join('、')}${pending.length > 3 ? '…' : ''}`
          : `｜待办/日程 ${schedules.length} 项全部完成`
      return `- ${conv.id} [${conv.state}] ${conv.title}｜类型 ${conv.type}${conv.summary}｜更新 ${formatRosterTime(conv.updatedAt)}${todoSegment}`
    })
    return `Orchestrator roster（dispatch 用 conversationId 复用子会话；get 看详情）：\n${lines.join('\n')}`
  }

  private leadTools(agent: Agent) {
    const parentId = () => String(agent.session.id)
    const requireLead = (exec: ToolRunContext) => {
      if (exec.agent !== agent || !this.isLead(agent)) throw new Error('编排工具仅在主控预设中可用')
    }
    return [
      defineTool({
        name: 'orchestrator_dispatch',
        description: '新建工作流，或把新需求派发给已有持久子会话；目标会话正忙时会自动中断旧任务并把新需求注入同一子会话。',
        parameters: DISPATCH_TOOL_PARAMETERS,
        output: sharedJsonOutput,
        execute: async (args: unknown, exec: ToolRunContext) => {
          requireLead(exec)
          return toJson(await this.dispatch(args, agent))
        },
      }),
      archiveTool(async (ids, exec) => {
        requireLead(exec)
        // 结果回投、定时消息等非真人轮次不能主动清理会话。
        const events = agent.session.snapshotEvents()
        for (let i = events.length - 1; i >= 0; i--) {
          const event = events[i]
          if (event.type === 'turn/start' || event.type === 'turn/end') break
          if (event.type === 'user/message' && event.data.source.kind === 'user') return this.archiveBatch(parentId(), ids, undefined, exec.signal)
        }
        throw new Error('仅在用户明确要求清理或放弃整个事项时才可归档')
      }),
      defineTool({
        name: 'orchestrator_get',
        description: '读取一个工作流的路由卡摘要、待办/日程和任务列表，不读取子会话全文。',
        parameters: { conversationId: { type: 'string', required: true } },
        output: sharedJsonOutput,
        execute: async (args: unknown, exec: ToolRunContext) => {
          requireLead(exec)
          const parsed = conversationIdInputSchema.safeParse(args)
          if (!parsed.success) return toJson({ error: 'conversation not found' })
          const { conversationId } = parsed.data
          const conv = this.conversationById(conversationId)
          if (!conv || conv.archivedAt || conv.parentSessionId !== parentId()) return toJson({ error: 'conversation not found' })
          const tasks = this.tasksOf(conv.id)
            .map(task => ({
              subject: task.subject,
              status: task.status,
              ...task.progressNote ? { progressNote: task.progressNote } : {},
              ...task.pendingRequests?.length ? { pendingRequests: task.pendingRequests } : {},
              ...task.pause ? { pause: task.pause } : {},
              ...task.result ? { answer: task.result } : {},
              ...task.artifacts?.length ? { artifacts: task.artifacts } : {},
              ...task.error ? { error: task.error, ...task.reasonCode ? { reasonCode: task.reasonCode } : {} } : {},
              updatedAt: task.updatedAt,
            }))
          const todos = this.schedulesOf(conv.id).map(schedule => ({
            id: schedule.id,
            title: schedule.title,
            status: schedule.status,
            priority: schedule.priority,
            ...schedule.allDay ? { allDay: true } : {},
            ...schedule.startAt ? { startAt: schedule.startAt } : {},
            ...schedule.endAt ? { endAt: schedule.endAt } : {},
            ...schedule.remindAt ? { remindAt: schedule.remindAt } : {},
            ...schedule.location ? { location: schedule.location } : {},
            ...schedule.links.length ? { links: schedule.links } : {},
            ...schedule.contacts.length ? { contacts: schedule.contacts } : {},
            ...schedule.attachments.length ? { attachments: schedule.attachments } : {},
            ...schedule.remark ? { remark: schedule.remark } : {},
          }))
          return toJson({
            title: conv.title,
            type: conv.type,
            state: conv.state,
            ...conv.workspaceName ? { workspaceName: conv.workspaceName } : {},
            createdAt: conv.createdAt,
            updatedAt: conv.updatedAt,
            outline: { summary: conv.outline.summary },
            todos,
            tasks,
          })
        },
      }),
    ]
  }

  private async dispatch(rawArgs: unknown, parent: Agent): Promise<any> {
    const parsed = dispatchInputSchema.safeParse(rawArgs)
    if (!parsed.success) return { kind: 'error', error: parsed.error.issues[0]?.message ?? 'invalid orchestrator_dispatch arguments' }
    const args: DispatchInput = parsed.data
    const parentSessionId = String(parent.session.id)

    let provisioned: DispatchProvision
    try {
      provisioned = await this.serialize(() => this.provisionDispatch(args, parent, parentSessionId))
    } catch (error) {
      return { kind: 'error', error: String(error instanceof Error ? error.message : error) }
    }
    if (provisioned.ok === false) return provisioned.result
    return { ok: true, status: 'background', conversationId: provisioned.conv.id }
  }

  private archiveCutoff() {
    const days = this.configRefs?.forgetDay?.get() ?? DEFAULT_FORGET_DAY
    if (!Number.isSafeInteger(days) || days < 1) throw new Error('归档候选天数须为正整数')
    return Date.now() - days * 86_400_000
  }

  /** 看板的活动标记有防抖，归档必须读取最新目录，暂停中的定时任务也要保护。 */
  private async archiveExclusions() {
    const schedule = this.scheduleService()
    if (!schedule) throw new Error('定时任务服务不可用，已跳过自动归档')
    const children = new Set<string>()
    for (const { status, target } of await schedule.catalog()) {
      if (target.sessionId && (status === 'active' || status === 'paused')) children.add(target.sessionId)
    }
    const pending = new Set<string>()
    for (const [, item] of this.schedules().entries()) {
      if (item.status === 'pending') pending.add(item.conversationId)
    }
    return (conv: ConversationRecord, tasks: TaskRecord[]) =>
      children.has(conv.childSessionId) || pending.has(conv.id)
      || this.hostCtx.agents.get(conv.childSessionId as SessionId)?.status === 'running'
      || tasks.some(task => !isTerminal(task.status) || task.delivery?.state === 'pending')
  }

  private async archiveReview(): Promise<ArchiveReview> {
    const parentSessionId = this.requireDomain().table('bindings').get('lead')?.sessionId
    const candidates = new Map<string, number>()
    if (!parentSessionId) return { parentSessionId: '', candidates, text: '' }
    const excluded = await this.archiveExclusions()
    const cutoff = this.archiveCutoff()
    const history = new Map<string, TaskRecord[]>()
    for (const [, task] of this.tasks().entries()) {
      if (task.parentSessionId !== parentSessionId) continue
      const tasks = history.get(task.conversationId) ?? []
      tasks.push(task)
      history.set(task.conversationId, tasks)
    }
    const items = []
    for (const [, conv] of this.conversations().entries()) {
      if (conv.parentSessionId !== parentSessionId) continue
      const last = conv.lastTaskId && this.taskById(conv.lastTaskId)
      if (!last || !eligibleForArchive(conv, last, cutoff)) continue
      const tasks = history.get(conv.id) ?? []
      if (excluded(conv, tasks)) continue
      candidates.set(conv.id, conv.revision)
      items.push({
        conversationId: conv.id, title: conv.title, endedAt: last.endedAt, status: last.status,
        dispatchCount: tasks.length, result: rosterExcerpt(last.result ?? last.error, 160),
        recentRequests: tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 3)
          .map(task => rosterExcerpt(task.prompt, 100)),
      })
    }
    items.sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt))
    return { parentSessionId, candidates, text: `归档候选（${timestamp()}，按结束时间从近到远）：\n${JSON.stringify(items)}` }
  }

  async archiveConversation({ parentSessionId, conversationId, revision }: ArchiveConversationRequest) {
    await this.ready
    await this.serialize(() => {
      this.requireConversationAccess(parentSessionId, conversationId)
      return this.archiveOne(parentSessionId, conversationId, { revision })
    })
    return { ok: true as const }
  }

  private async archiveBatch(parentSessionId: string, ids: string[], review?: ArchiveReview, signal?: AbortSignal) {
    const archived: string[] = []
    const skipped: { conversationId: string; error: string }[] = []
    for (const id of ids) {
      try {
        if (review && !review.candidates.has(id)) throw new Error('不在本轮候选中')
        await this.serialize(() => {
          signal?.throwIfAborted()
          return this.archiveOne(parentSessionId, id, { revision: review?.candidates.get(id), maintenance: !!review, signal })
        })
        archived.push(id)
      } catch (e) {
        signal?.throwIfAborted()
        skipped.push({ conversationId: id, error: e instanceof Error ? e.message : '归档失败' })
      }
    }
    return { archived, skipped }
  }

  private tasksOf(conversationId: string) {
    return [...this.tasks().entries()].map(([, task]) => task).filter(task => task.conversationId === conversationId)
  }

  private async archiveOne(parentSessionId: string, id: string,
    { revision, maintenance = false, signal }: { revision?: number; maintenance?: boolean; signal?: AbortSignal }) {
    const conv = this.conversationById(id)
    if (!conv || conv.parentSessionId !== parentSessionId) throw new Error('找不到子会话')
    if (conv.archivedAt) {
      if (conv.archivePending) await this.recoverArchive(conv)
      if (this.conversationById(id)?.archivedAt) return
      throw new Error('上次归档未完成，请重试')
    }
    if (revision !== undefined && revision !== conv.revision) throw new Error('子会话已变化，请重新确认')
    const registry = this.hostCtx.get('workspaceRegistry')
    if (!registry) throw new Error('工作区尚未就绪')
    const tasks = this.tasksOf(id)
    if (maintenance) {
      const excluded = await this.archiveExclusions()
      const last = conv.lastTaskId ? this.taskById(conv.lastTaskId) : undefined
      if (!eligibleForArchive(conv, last, this.archiveCutoff()) || excluded(conv, tasks)) {
        throw new Error('会话已不符合自动归档条件')
      }
    }
    // 先记录意图。原生归档落盘后若进程退出，重启时仍可补齐任务状态。
    signal?.throwIfAborted()
    const pending = { ...conv, archivedAt: timestamp(), archivePending: true }
    await this.conversations().put(id, pending)
    const child = conv.childSessionId as SessionId
    try {
      signal?.throwIfAborted()
      await registry.archiveSession(child, { stopActivity: !maintenance })
    } catch (error) {
      if (!registry.archivedSessionIds.includes(child)) {
        await this.conversations().put(id, conv)
        throw error
      }
    }
    await this.finishArchive(pending, tasks)
  }

  private async recoverArchive(conv: ConversationRecord) {
    const registry = this.hostCtx.get('workspaceRegistry')
    if (!registry) throw new Error('工作区尚未就绪')
    if (registry.archivedSessionIds.includes(conv.childSessionId as SessionId)) {
      await this.finishArchive(conv, this.tasksOf(conv.id))
    } else {
      await this.conversations().put(conv.id, { ...conv, archivedAt: undefined, archivePending: undefined })
      this.emitChanged()
    }
  }

  private async finishArchive(conv: ConversationRecord, tasks: TaskRecord[]) {
    const reason = '子会话已归档'
    this.workerExecutions.get(conv.childSessionId)?.invalidate(new Error(reason))
    for (const task of tasks) {
      if (!isTerminal(task.status)) {
        await this.tasks().put(task.id, interruptTaskForRevision(task, reason, conv.archivedAt))
      } else if (task.delivery?.state === 'pending') {
        await this.tasks().put(task.id, { ...task, revision: task.revision + 1, delivery: undefined })
      }
    }
    await this.conversations().put(conv.id, {
      ...conv, archivePending: undefined, state: 'idle', activeTaskId: null,
      updatedAt: conv.archivedAt!, revision: conv.revision + 1,
    })
    this.emitChanged()
  }

  private async provisionDispatch(
    args: DispatchInput,
    parent: Agent,
    parentSessionId: string,
  ): Promise<DispatchProvision> {
    let conv: ConversationRecord
    let task: TaskRecord
    const at = timestamp()

    if (args.conversationId) {
      const existing = this.conversationById(args.conversationId)
      if (!existing || existing.parentSessionId !== parentSessionId) return { ok: false, result: { kind: 'error', error: 'conversation not found' } }
      if (existing.archivedAt) throw new Error('该子会话已永久归档，无法复用')
      if (existing.state === 'failed') throw new Error('该工作流已失效，无法复用')
      const binding = await this.workerCatalog.resolve(id => this.hostCtx.agentPresets.resolve(id), args.type, existing)
      await this.withAgent(existing.childSessionId, agent => this.assertWorkerPreset(agent, binding))
      if (binding.type === COMMON_WORKER) await this.refreshWorkerModelIfUnavailable(existing.childSessionId, parent)

      const active = existing.activeTaskId ? this.taskById(existing.activeTaskId) : undefined
      const predecessor = active && !isTerminal(active.status) ? active : undefined

      task = buildTask(args, {
        id: createId('task'),
        parentSessionId,
        conversationId: existing.id,
        predecessorTaskId: existing.lastTaskId,
      })
      conv = predecessor
        ? reviseConversation(existing, task.id, at)
        : activateConversation(existing, task.id, at)
      // subject 与会话标题同源：复用时主题有变化则同步更新会话标题（看板/roster/侧栏一致）。
      const titleChanged = args.subject !== existing.title
      if (titleChanged) conv = { ...conv, title: args.subject }
      conv = appendOutlineSubject(conv, args.subject)
      const tasks = this.tasks()
      await tasks.put(task.id, task)
      let predecessorWritten = false
      try {
        if (predecessor) {
          const interrupted = interruptTaskForRevision(predecessor, `被新需求「${args.subject}」接管`, at)
          await tasks.put(predecessor.id, interrupted)
          predecessorWritten = true
        }
        await this.putPair(conv)
      } catch (error) {
        // The RC1 store commits per record. In a recoverable write failure, restore the old task
        // and remove the unlaunched successor before releasing the service's serialization lock.
        const compensation: Promise<unknown>[] = []
        if (predecessorWritten && predecessor) compensation.push(tasks.put(predecessor.id, predecessor))
        compensation.push(tasks.delete(task.id))
        for (const result of await Promise.allSettled(compensation)) {
          if (result.status === 'rejected') this.hostCtx.logger.warn(`orchestrator: rollback dispatch ${task.id} failed: ${String(result.reason)}`)
        }
        throw error
      }

      const reason = new Error('任务已被新需求接管，停止等待用户作答')
      const executions = this.workerExecutions.get(existing.childSessionId)
      const revoked = predecessor?.status === 'paused'
        ? executions?.invalidate(reason, predecessor.id)
        : predecessor || executions?.active() ? executions?.invalidate(reason) : undefined
      if (revoked || predecessor && predecessor.status !== 'paused') {
        // cancel 本身失败不应拖垮新任务：取消当前轮次后照常注入，新需求在旧轮次收敛后运行。
        try {
          await this.interruptWorker(existing.childSessionId)
        } catch (interruptError) {
          this.hostCtx.logger.warn(`orchestrator: cancel before revise failed, continue with inject: ${String(interruptError)}`)
        }
      }
      try {
        const text = (predecessor ? revisionPrompt(task) : workerPrompt(task)) + todoStatusSection(this.schedulesOf(conv.id))
        // 取消后的 followup 会排队并在被中止轮次收敛为 idle 后开启新一轮（agent-loop 的 wake 收敛语义）。
        await this.deliverToWorker(
          conv.childSessionId, task.id, text,
          `orchestrator ${predecessor ? 'revise' : 'task'} ${task.subject}`,
        )
        if (titleChanged) await this.renameWorkerSession(conv.childSessionId)
      } catch (error) {
        return { ok: false, result: await this.failLaunch(conv, task, error) }
      }
    } else {
      const binding = await this.workerCatalog.resolve(id => this.hostCtx.agentPresets.resolve(id), args.type)
      const conversationId = createId('conv')
      const taskId = createId('task')
      const childSessionId = randomUUID()
      const parentCwd = parent.session.header.cwd
      if (!parentCwd) throw new Error('当前主会话缺少工作区，无法创建子会话工作区')
      if (!args.workspaceName) throw new Error('新建子会话缺少 workspaceName（英文小写 slug）')
      const workspace = await buildChildWorkspace(parentCwd, args.workspaceName)
      await mkdir(workspace.dir, { recursive: true })
      const provisional = createConversation({
        id: conversationId,
        childSessionId,
        parentSessionId,
        title: args.subject,
        type: binding.type,
        preset: binding.preset,
        workspaceName: workspace.name,
        workspaceDir: workspace.dir,
      })
      conv = appendOutlineSubject({ ...provisional, activeTaskId: taskId, lastTaskId: taskId }, args.subject)
      task = buildTask(args, { id: taskId, parentSessionId, conversationId, predecessorTaskId: null })
      await this.putPair(conv, task)
      try {
        await this.createWorkerAgent(childSessionId, workspace.dir, parent, conv.title, binding)
        await this.deliverToWorker(childSessionId, task.id, workerPrompt(task) + todoStatusSection(this.schedulesOf(conv.id)), `orchestrator task ${task.subject}`)
      } catch (error) {
        return { ok: false, result: await this.failLaunch(conv, task, error, workspace.dir) }
      }
    }

    // 派发已被接收。快速 Worker 如果已经结算，只补启动时间。
    const acceptedTask = this.taskById(task.id)
    const acceptedConv = this.conversationById(conv.id)
    if (acceptedTask && acceptedConv) {
      const now = timestamp()
      let nextTask = acceptedTask
      if (acceptedTask.status === 'queued') {
        nextTask = { ...acceptedTask, revision: acceptedTask.revision + 1, updatedAt: now, status: 'running', startedAt: acceptedTask.startedAt ?? now }
      } else if (!acceptedTask.startedAt) {
        nextTask = { ...acceptedTask, revision: acceptedTask.revision + 1, startedAt: acceptedTask.createdAt }
      }
      const nextConv = acceptedConv.state === 'provisioning' ? startConversation(acceptedConv, now) : acceptedConv
      if (nextTask !== acceptedTask || nextConv !== acceptedConv) await this.putPair(nextConv, nextTask)
      conv = nextConv
      task = nextTask
    }
    return { ok: true, conv, task }
  }

  /** 在 withoutInitiator 上下文里解析并操作一个会话 Agent；解析失败直接抛出。 */
  private async withAgent<T>(sessionId: string, work: (agent: Agent) => T | Promise<T>): Promise<T> {
    return this.hostCtx.agents.withoutInitiator(async () => {
      const resolved = await this.hostCtx.sessionController.resolveAgent(sessionId as SessionId)
      if ('error' in resolved) throw resolved.error
      return work(resolved.agent)
    })
  }

  /** 宿主 schedule 服务（本地结构化类型，组合未挂载时整体降级为无标记）。 */
  private scheduleService(): ScheduleServiceLike | undefined {
    return this.hostCtx.get?.('schedule') as ScheduleServiceLike | undefined
  }

  private queueScheduleMarkSync(): void {
    if (this.scheduleSyncTimer) clearTimeout(this.scheduleSyncTimer)
    this.scheduleSyncTimer = setTimeout(() => {
      this.scheduleSyncTimer = undefined
      void this.syncScheduleMarks().catch(error => {
        this.hostCtx.logger.warn(`orchestrator: schedule mark sync failed: ${String(error)}`)
      })
    }, SCHEDULE_SYNC_DEBOUNCE_MS)
    this.scheduleSyncTimer.unref()
  }

  private async syncScheduleMarks(): Promise<void> {
    const schedule = this.scheduleService()
    if (!schedule) return
    const active = new Map<string, Set<string>>()
    for (const { id, status, target } of await schedule.catalog()) {
      if (status !== 'active' || !target.sessionId || !['session', 'new_once'].includes(target.kind)) continue
      const ids = active.get(target.sessionId) ?? new Set<string>()
      ids.add(id)
      active.set(target.sessionId, ids)
    }
    let changed = false
    for (const [, conv] of this.conversations().entries()) {
      const key = conv.childSessionId
      const next = active.get(key) ?? new Set<string>()
      const previous = this.activeScheduleIds.get(key)
      changed ||= previous?.size !== next.size && Boolean(previous?.size || next.size)
        || [...next].some(id => !previous?.has(id))
      if (next.size) this.activeScheduleIds.set(key, next)
      else this.activeScheduleIds.delete(key)
    }
    if (changed) this.emitChanged()
  }

  private async renameWorkerSession(childSessionId: string): Promise<void> {
    const conv = this.conversationByChild(childSessionId)
    if (!conv) return
    try {
      await this.withAgent(childSessionId, ({ session }) => this.syncWorkerTitle(session, conv.title))
    } catch (error) {
      this.hostCtx.logger.warn(`orchestrator: rename worker session failed: ${String(error)}`)
    }
  }

  private syncWorkerTitle(session: Agent['session'], title: string): void {
    const service = this.hostCtx.sessionTitle
    if (service.get(session)?.title !== title) service.rename(session, title)
  }

  /** 设置项只有 provider/model 同时存在才构成有效覆盖。 */
  private configuredWorkerModel(): ExactModelSelection | undefined {
    const provider = this.configRefs?.workerProvider?.get()?.trim()
    const model = this.configRefs?.workerModel?.get()?.trim()
    if (!provider || !model) return undefined
    const reasoningEffort = this.configRefs?.workerReasoningEffort?.get()?.trim()
    return { provider, model, ...reasoningEffort ? { reasoningEffort: reasoningEffort as ReasoningEffort } : {} }
  }

  /** false 仅表示目录明确不含该模型；目录查询失败返回 undefined，避免误改正常会话。 */
  private async modelAvailable(selection: ModelSelectionLike): Promise<boolean | undefined> {
    if (!hasExactModel(selection)) return undefined
    try {
      const catalog = await this.hostCtx.get('modelController')?.catalog()
      if (!catalog) return undefined
      const group = catalog.groups.find(item => item.id === selection.provider)
      if (!group) return catalog.failures.some(item => item.id === selection.provider) ? undefined : false
      const model = group.models.find(item => item.id === selection.model)
      if (!model) return false
      if (selection.reasoningEffort && model.reasoning
        && !model.reasoning.efforts.some(item => item.id === selection.reasoningEffort)) return false
      return true
    } catch (error) {
      this.hostCtx.logger.warn(`orchestrator: model availability check failed: ${String(error)}`)
      return undefined
    }
  }

  private withModelSelection(parent: Agent, selection: ExactModelSelection): Agent['options'] {
    return {
      ...parent.options,
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: selection.reasoningEffort,
    }
  }

  /**
   * Worker 的模型选项。Agent.options 只是会话创建时的快照：用户在主会话里切换模型走
   * 会话级选择（model/selection 事件 + requestHeader），不回写 options。这里按
   * 公开 agent.model.current() 解析主会话当前生效模型（会话选择、请求头、全局默认），
   * 可用 Worker 默认设置优先，覆盖 provider/model/reasoningEffort；
   * 任一步读取失败回退到创建快照。Worker 首个请求头落盘后，后续轮次沿用它。
   */
  private async workerModelOptions(parent: Agent): Promise<Agent['options']> {
    const configured = this.configuredWorkerModel()
    if (configured) {
      if (await this.modelAvailable(configured) !== false) return this.withModelSelection(parent, configured)
      this.hostCtx.logger.warn(`orchestrator: configured worker model unavailable, inherit lead: ${configured.provider}/${configured.model}`)
    }
    try {
      const current = parent.model.current()
      if (hasExactModel(current)) return this.withModelSelection(parent, current)
    } catch (error) {
      this.hostCtx.logger.warn(`orchestrator: read lead model selection failed: ${String(error)}`)
    }
    return { ...parent.options }
  }

  /** 旧 Worker 保持原模型；仅在模型明确失效时按新 Worker 的优先级重选，不重建会话。 */
  private async refreshWorkerModelIfUnavailable(childSessionId: string, parent: Agent): Promise<void> {
    await this.withAgent(childSessionId, async agent => {
      const current = agent.model.current()
      if (!current || await this.modelAvailable(current) !== false) return
      const next = await this.workerModelOptions(parent)
      if (!hasExactModel(next) || await this.modelAvailable(next) !== true) {
        this.hostCtx.logger.warn(`orchestrator: worker model unavailable and no replacement found: ${current.provider}/${current.model}`)
        return
      }
      const selection = {
        provider: next.provider,
        model: next.model,
        ...next.reasoningEffort ? { reasoningEffort: next.reasoningEffort } : {},
      }
      agent.model.select(selection)
      this.hostCtx.logger.info(`orchestrator: worker model reassigned: ${current.provider}/${current.model} -> ${selection.provider}/${selection.model}`)
    })
  }

  /**
   * 创建根级别的 Worker 会话：与主会话同为一等会话（不带 origin/delegationDepth 的
   * subagent 血统），因此 schedule 等只对 depth-0 会话开放的宿主能力对 Worker 可用。
   * cwd 与 agentPreset 直接写入 session header，冷恢复后保持不变；模型优先使用默认设置。
   */
  private async createWorkerAgent(childSessionId: string, cwd: string, parent: Agent, title: string, { type, preset }: WorkerBinding): Promise<void> {
    await this.hostCtx.agents.withoutInitiator(async () => {
      const handle = await this.hostCtx.agents.create({
        sessionId: childSessionId as SessionId,
        meta: { cwd, agentPreset: preset },
        ...(type === COMMON_WORKER ? { agentOptions: await this.workerModelOptions(parent) } : {}),
        // agents.create 是底层工厂：写入 session header 不会自动装载预设。
        // 与 sessionController 的创建路径一致，在发布 Agent 前绑定工具与 persona。
        setup: async agentCtx => { await this.hostCtx.agentPresets.mount(agentCtx, preset) },
        signal: AbortSignal.timeout(LAUNCH_ACCEPT_TIMEOUT_MS),
      })
      if (type !== COMMON_WORKER && !handle.agent.model.current()) {
        const selection = parent.model.current()
        if (hasExactModel(selection)) handle.agent.model.select(selection)
      }
      try {
        // 自动标题只响应真人消息（source=orchestrator 的任务注入不触发），显式命名为任务主题。
        this.syncWorkerTitle(handle.agent.session, title)
      } catch (titleError) {
        this.hostCtx.logger.warn(`orchestrator: rename worker session failed: ${String(titleError)}`)
      }
    })
  }

  /**
   * 向 Worker 会话投递任务消息：resolveAgent 恢复冷会话后 followup 排队（空闲即开轮；
   * 改单时排在被中止轮次之后运行）。消息经 flush 落盘后才算投递成功，
   * 与 dsh-schedule 的提醒投递是同一机制。
   */
  private async deliverToWorker(childSessionId: string, taskId: string, text: string, summary: string): Promise<void> {
    await this.withAgent(childSessionId, async (agent) => {
      const message = createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'orchestrator', form: 'notice', summary: summary.slice(0, 120) },
      })
      const executions = this.workerExecutions.get(childSessionId)
      if (!executions) throw new Error('Worker 轮次跟踪尚未就绪')
      executions.enqueue(message.id, taskId)
      try {
        agent.followup(message)
        const flushed = await this.hostCtx.sessions.flush(agent.session)
        if (!flushed) throw new Error('Session persistence did not acknowledge orchestrator worker prompt')
      } catch (error) {
        executions.invalidate(new Error('Worker 派发失败'), taskId)
        throw error
      }
    })
  }

  /** 取消 Worker 当前轮次（改单前置）：原因记为 parent，turn/end 据此归类为 revision。 */
  private async interruptWorker(childSessionId: string): Promise<void> {
    await this.withAgent(childSessionId, agent => agent.cancel({ kind: 'parent' }, { keepInbox: true }))
  }

  private async failLaunch(conv: ConversationRecord, task: TaskRecord, error: unknown, newWorkspace?: string): Promise<unknown> {
    const now = timestamp()
    if (newWorkspace) await rmdir(newWorkspace).catch(() => undefined)
    const failedTask = gateTaskDelivery(failTask(task, String(error), now), this.deliveryToggles())
    const failedConv = failConversation(settleConversation(conv, failedTask, now), now)
    await this.putPair(failedConv, failedTask)
    if (failedTask.delivery?.state === 'pending') void this.deliverPendingTask(failedTask.id)
    return { kind: 'error', error: String(error) }
  }


  /**
   * task_todo 的会话级副作用：create/update 写入独立日程表
   * （Host 分配 id；update 的 id 必须属于当前会话，未知 id 抛错，不产生部分写入）。
   * 必须在 serialize 串行块内调用；路由卡摘要已改由 dispatch 侧维护。
   */
  private async todoFromWorker(rawArgs: unknown, childSessionId: string, execution: WorkerExecution, signal?: AbortSignal): Promise<unknown> {
    this.requireWorkerExecution(childSessionId, execution, signal)
    const parsed = taskTodoInputSchema.safeParse(rawArgs)
    if (!parsed.success) {
      const detail = parsed.error.issues.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ')
      throw new Error(`invalid task_todo arguments: ${detail}`)
    }
    return this.serialize(async () => {
      const conv = this.conversationByChild(childSessionId)
      this.requireWorkerExecution(childSessionId, execution, signal)
      const taskId = execution.origin.taskId!
      if (!conv || conv.archivedAt) throw new Error('当前子会话已无法更新待办')
      const unreported = !conv.activeTaskId && execution.userInput && !execution.userInput.resumeFrom && !this.taskById(taskId)
      if (conv.activeTaskId !== taskId && !unreported) throw new Error('当前派发任务已结束或被接管')
      const changes = planScheduleChanges(conv, parsed.data, this.schedulesOf(conv.id))
      for (const item of changes) {
        await this.schedules().put(item.id, item)
      }
      if (changes.length > 0) this.emitChanged()
      return { ok: true as const, todos: todoProjection(this.schedulesOf(conv.id)) }
    })
  }

  private workerContinuation(childSessionId: string, executions: WorkerExecutions) {
    const taskId = this.conversationByChild(childSessionId)?.activeTaskId
    if (!taskId) return
    const ending = executions.endingPause
    if (ending?.taskId === taskId) return ending
    const task = this.taskById(taskId)
    if (task?.status === 'paused' && task.pauseSource) return { taskId, source: task.pauseSource }
  }

  private async commitWorkerResume(childSessionId: string, execution: WorkerExecution): Promise<void> {
    await this.serialize(async () => {
      this.requireWorkerExecution(childSessionId, execution)
      const conv = this.conversationByChild(childSessionId)
      if (!conv || conv.archivedAt) throw new Error('当前子会话已无法续接')
      const taskId = execution.origin.taskId!
      const previous = conv.activeTaskId === taskId ? this.taskById(taskId) : undefined
      if (previous?.status !== 'paused' || previous.pauseSource?.eventId !== execution.userInput?.resumeFrom) {
        throw new Error('当前任务已无法续接')
      }
      const task = resumeTask(previous, timestamp())
      try {
        await this.putPair(activateConversation(conv, task.id, task.updatedAt), task)
      } catch (error) {
        if (this.taskById(task.id)?.revision === task.revision) await this.tasks().put(task.id, previous)
        throw error
      }
    })
  }

  private onWorkerSessionEvent(childSessionId: string, event: SessionEvent): void {
    const executions = this.workerExecutions.get(childSessionId)
    if (!executions) return
    switch (event.type) {
      case 'turn/start': executions.start(event.data.turn); return
      case 'user/message': {
        const execution = executions.enter(event.data.id)
        if (execution?.userInput?.resumeFrom) {
          execution.resumeCommit = this.commitWorkerResume(childSessionId, execution)
          void execution.resumeCommit.catch(error => {
            this.hostCtx.logger.warn(`orchestrator: bind Worker user input failed: ${String(error)}`)
          })
        }
        return
      }
      case 'assistant/message': {
        const execution = executions.active()
        if (execution?.entered && execution.turn === event.data.turn) {
          execution.model = readModelAttribution(event.data.message) ?? execution.model
        }
        return
      }
      case 'todo/write': {
        const execution = executions.active()
        if (execution?.entered && execution.origin.taskId) this.queueTodoProgress(childSessionId, event.data.todos, execution)
        return
      }
      case 'tool/call': executions.rootCall(event.data.turn, event.data.callId); return
      case 'deliverables/presented': {
        const execution = executions.active()
        if (execution?.turn === event.data.turn && execution.presentedFiles) {
          for (const file of event.data.files) execution.presentedFiles.add(file.path)
        }
        return
      }
      case 'step/end': executions.endStep(event.data.turn); return
      case 'turn/end': {
        const execution = executions.finish(event.data.turn)
        this.queueScheduleMarkSync()
        if (!execution) return
        if (!execution.origin.taskId || execution.userInput && !execution.entered) return
        const cause = execution.revoked ? 'revision' : classifyWorkerTurnEnd(event.data.reason)
        let pause: ReturnType<typeof workerPause>
        if (!cause && event.data.reason?.kind === 'completed' && execution.concludingCalls?.size) {
          try { pause = workerPause(requireInteractionCore(this.hostCtx), childSessionId, execution) }
          catch (error) { this.hostCtx.logger.warn(`orchestrator: read worker pause failed: ${String(error)}`) }
        }
        const commit = this.settleWorkerTurn(childSessionId, cause, execution.origin.taskId, execution.model,
          pause && { ...pause, progressSteps: execution.progressSteps })
        // A new turn can claim its message before asynchronous turn/end persistence finishes.
        if (pause) {
          executions.endingPause = { taskId: execution.origin.taskId, source: pause.source, commit }
          executions.closeInteractions(execution)
        }
        void commit.catch(error => {
          this.hostCtx.logger.warn(`orchestrator: worker turn/end handler failed: ${String(error)}`)
        }).finally(() => {
          if (executions.endingPause?.commit === commit) executions.endingPause = undefined
        })
      }
    }
  }

  private async bindScheduleCreateResult(childSessionId: string, exec: Pick<ToolExecution, 'callId' | 'rootCallId'>,
    result: ToolExecutionResult): Promise<void> {
    if (result.isError || exec.callId !== exec.rootCallId) return
    const scheduleId = (result.value as { id?: unknown } | undefined)?.id
    if (typeof scheduleId !== 'string' || !scheduleId.trim()) return
    const execution = this.workerExecutions.get(childSessionId)?.active()
    if (!execution?.entered || !execution.rootCalls.has(exec.rootCallId)) return
    const conv = this.conversationByChild(childSessionId)
    const taskId = conv && this.executionTaskId(conv, execution)
    if (!taskId) return
    await this.serialize(async () => {
      const task = this.taskById(taskId)
      if (!task || task.scheduleIds.includes(scheduleId) || execution.revoked) return
      await this.tasks().put(task.id, {
        ...task,
        scheduleIds: [...task.scheduleIds, scheduleId],
        revision: task.revision + 1,
        updatedAt: timestamp(),
      })
      this.emitChanged()
    })
  }

  private async syncWorkerQuestions(childSessionId: string, executions: WorkerExecutions): Promise<void> {
    await this.serialize(async () => {
      const execution = executions.active()
      const taskId = execution?.origin.taskId
      if (!execution?.entered || !taskId || this.workerExecutions.get(childSessionId) !== executions) return
      const conv = this.conversationByChild(childSessionId)
      const task = this.taskById(taskId)
      if (!task || !conv || conv.activeTaskId !== taskId || task.status === 'paused' || isTerminal(task.status)) return
      const pendingRequests = pendingWorkerRequests(requireInteractionCore(this.hostCtx), childSessionId, execution)
        .map(request => ({ requestId: request.requestId, title: request.card.title }))
      if (JSON.stringify(task.pendingRequests ?? []) === JSON.stringify(pendingRequests)) return
      const at = timestamp()
      const projected = transitionTask(task, pendingRequests.length
        ? { status: 'input_required', pendingRequests }
        : { status: 'running' }, at)
      const next = pendingRequests.length
        ? conv.state === 'input_required' ? conv : awaitingConversation(conv, at)
        : { ...conv, state: 'running' as const, revision: conv.revision + 1, updatedAt: at }
      await this.putPair(next, projected)
    })
  }

  private async reportFromWorker(
    status: TaskReportStatus,
    rawArgs: unknown,
    childSessionId: string,
    execution: WorkerExecution,
    exec: ToolRunContext,
  ) {
    this.requireWorkerExecution(childSessionId, execution, exec.signal)
    const parsed = taskReportInputSchemas[status].safeParse(rawArgs)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ')
      throw new Error(`invalid task_${status} arguments: ${detail}`)
    }
    const report = status === 'completed' ? normalizeCompletedDisplay(parsed.data as TaskCompletedInput) : parsed.data
    const input = { ...report, status } as TaskTransitionInput
    const taskId = execution.origin.taskId!
    const fingerprint = status === 'completed' || status === 'failed'
      ? createHash('sha256').update(JSON.stringify(input)).digest('hex')
      : undefined
    const core = requireInteractionCore(this.hostCtx)
    let shouldDeliver = false
    const result = await this.serialize(async () => {
      const conv = this.conversationByChild(childSessionId)
      if (!conv || conv.archivedAt) throw new Error(`task_${status} is only available in a managed worker`)
      this.requireWorkerExecution(childSessionId, execution, exec.signal)
      const stored = this.taskById(taskId)
      let previous = stored
      if (!previous && !conv.activeTaskId && execution.userInput && !execution.userInput.resumeFrom) {
        const prompt = execution.userInput.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
        previous = createTask({
          id: taskId, parentSessionId: conv.parentSessionId, conversationId: conv.id, predecessorTaskId: conv.lastTaskId,
          subject: conv.title, prompt: prompt || '用户在子会话发送了附件', silent: true,
        })
        previous = { ...previous, startedAt: previous.createdAt, progressSteps: execution.progressSteps ?? [] }
      }
      if (!previous || previous.conversationId !== conv.id) throw new Error('当前派发的任务记录不存在')
      const receipt = previous.settlement?.executionId === execution.id ? previous.settlement : undefined
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) throw new Error('本轮任务已结算')
        await this.repairReportedConversation(conv, previous, receipt.conversationRevision)
        this.workerExecutions.get(childSessionId)?.closeInteractions(execution)
        shouldDeliver = previous.delivery?.state === 'pending'
        return { ok: true as const, status: previous.status, todos: todoProjection(this.schedulesOf(conv.id)) }
      }
      if (stored && conv.activeTaskId !== taskId) throw new Error('当前派发任务已结束或被接管')
      if (previous.status === 'paused') throw new Error('当前任务尚未恢复')
      if (input.status === 'completed' && input.uiRef) {
        const display = core.resolveDisplay(childSessionId, input.uiRef)
        if (!display || display.sessionId !== childSessionId || !execution.rootCalls.has(display.rootCallId)
          || display.placement !== 'reference' || !display.card.expanded?.blocks.some(block => block.type === 'genui')) {
          throw new Error('uiRef 必须来自当前派发中的 create_ui')
        }
      }
      const pending = (!stored || fingerprint) ? pendingWorkerRequests(core, childSessionId, execution) : []
      if (fingerprint && (previous.status === 'input_required' || pending.length)) {
        throw new Error('仍有用户请求待答')
      }
      let completedFiles: Map<string, string> | undefined
      if (input.status === 'completed' && input.artifacts?.length) {
        const workspace = conv.workspaceDir ?? exec.agent?.session.header.cwd
        if (!workspace) throw new Error('当前子会话没有可交付文件的工作区')
        completedFiles = await resolveWorkerArtifactFiles(workspace, input.artifacts)
        this.requireWorkerExecution(childSessionId, execution, exec.signal)
      }
      const reportedArtifacts = completedFiles && [...completedFiles.values()]
      const update = await core.bind(exec).push({
        status: taskStatusEvent(status), version: 1, idempotencyKey: exec.callId,
        payload: reportedArtifacts ? { ...report, artifacts: reportedArtifacts } : report,
      })
      if (update.status === 'rejected') throw new Error(`Core 未接受任务状态：${update.message}`)
      this.requireWorkerExecution(childSessionId, execution, exec.signal)

      const pendingRequests = stored ? previous.pendingRequests : pending.map(request => ({ requestId: request.requestId, title: request.card.title }))
      const taskInput = input.status === 'running' && pendingRequests?.length
        ? { ...input, status: 'input_required' as const, pendingRequests }
        : input.status === 'completed' && reportedArtifacts ? { ...input, artifacts: reportedArtifacts }
        : input
      let task = gateTaskDelivery(
        transitionTask(withModelAttribution(previous, execution.model), taskInput),
        this.deliveryToggles(),
      )
      let next = conv
      if (fingerprint) {
        const artifacts = [...execution.artifacts?.values() ?? []]
          .filter(entry => entry.succeeded && completedFiles?.has(entry.artifact.canonicalPath))
          .map(entry => entry.artifact)
        task = {
          ...task,
          settlement: { executionId: execution.id, fingerprint, conversationRevision: conv.revision,
            ...(artifacts.length && { artifacts }) },
        }
        next = settleConversation(conv, task)
      } else if (!stored) {
        next = activateConversation(conv.state === 'failed' ? { ...conv, state: 'idle' } : conv, task.id, task.updatedAt)
        if (task.status === 'input_required') next = awaitingConversation(next, task.updatedAt)
      }
      try {
        if (fingerprint) {
          await this.tasks().put(task.id, task)
          execution.completedFiles = completedFiles && [...completedFiles.keys()]
          if (stored) this.workerExecutions.get(childSessionId)?.closeInteractions(execution)
        }
        await this.putPair(next, fingerprint ? undefined : task)
      } catch (error) {
        if (!stored && this.taskById(task.id)?.revision === task.revision) {
          await this.tasks().delete(task.id)
          execution.completedFiles = undefined
        }
        throw error
      }
      if (fingerprint) {
        if (!stored) this.workerExecutions.get(childSessionId)?.closeInteractions(execution)
        shouldDeliver = task.delivery?.state === 'pending'
      }
      return { ok: true as const, status: task.status, todos: todoProjection(this.schedulesOf(conv.id)) }
    })
    if (shouldDeliver) void this.deliverPendingTask(taskId)
    return result
  }

  /** Task 写入成功、Conversation 写入失败时，重试只补聚合状态。 */
  private async repairReportedConversation(conv: ConversationRecord, task: TaskRecord, revision: number): Promise<void> {
    if (conv.revision !== revision || conv.activeTaskId && conv.activeTaskId !== task.id) return
    if (task.status === 'completed' || task.status === 'failed') await this.putPair(settleConversation(conv, task))
  }

  /**
   * Worker 轮次结束的结算：已提交终态的任务在 settle 后 activeTaskId 为空，
   * 走到这里的都是“轮次结束了但任务没有终态”——手动停止与改单立即结算；
   * 无终态上报按失败处理。原生日程轮次单独执行。
   */
  private async settleWorkerTurn(
    childSessionId: string,
    endCause: WorkerTurnEndCause | undefined,
    taskId: string,
    model?: WorkerExecution['model'],
    pause?: NonNullable<ReturnType<typeof workerPause>> & { progressSteps?: ProgressStep[] },
  ): Promise<void> {
    let shouldDeliver = false
    let outcome: 'manual_stop' | 'revision' | 'failed' | undefined
    await this.serialize(async () => {
      const conv = this.conversationByChild(childSessionId)
      if (!conv || conv.archivedAt || conv.activeTaskId !== taskId) return
      const stored = this.taskById(taskId)
      if (!stored) return
      if (isTerminal(stored.status)) {
        if (stored.settlement) await this.repairReportedConversation(conv, stored, stored.settlement.conversationRevision)
        return
      }
      if (stored.status === 'paused') return
      const previous = withModelAttribution(stored, model)
      const now = timestamp()
      if (pause) {
        const task = pauseTask(previous, pause.details, pause.source, now)
        await this.putPair(pauseConversation(conv, taskId, now),
          pause.progressSteps ? { ...task, progressSteps: pause.progressSteps } : task)
        return
      }
      let task: TaskRecord
      let nextConv: ConversationRecord
      if (endCause === 'manual_stop') {
        task = interruptTaskForRevision(previous, '子会话执行被手动停止；工作流已保留，可继续派发新需求', now)
        // 手动停止需要通知主会话：挂起投递，由 deliverPendingTask 发通知；静默任务与设置页关闭 interrupted 投递时除外。
        if (!task.silent && deliveryEnabledFor(this.deliveryToggles(), 'interrupted')) {
          task = { ...task, delivery: { state: 'pending', attempts: 0 } }
          shouldDeliver = true
        }
        nextConv = settleConversation(conv, task, now)
        outcome = 'manual_stop'
      } else if (endCause === 'revision') {
        task = interruptTaskForRevision(previous, '旧轮次被新需求中断', now)
        nextConv = settleConversation(conv, task, now)
        outcome = 'revision'
      } else {
        task = gateTaskDelivery(
          failTask(previous, previous.status === 'queued' ? '子会话在任务开始前结束' : '子会话结束前未提交终态上报', now),
          this.deliveryToggles(),
        )
        nextConv = failConversation(settleConversation(conv, task, now), now)
        shouldDeliver = task.delivery?.state === 'pending'
        outcome = 'failed'
      }
      await this.putPair(nextConv, task)
    })
    if (outcome === 'manual_stop' || outcome === 'revision') {
      this.hostCtx.logger.info?.(`orchestrator: task ${taskId} interrupted by ${outcome}: ${childSessionId}`)
    }
    if (shouldDeliver) await this.deliverPendingTask(taskId)
  }

  /** 串行回写任务的投递状态（成功 delivered / 失败 attempts+1），看板经 changed 事件刷新。 */
  private async patchDelivery(
    taskId: string,
    expectedRevision: number,
    delivery: (current: TaskRecord) => TaskRecord['delivery'],
  ): Promise<boolean> {
    return this.serialize(async () => {
      const current = this.taskById(taskId)
      if (!current || current.revision !== expectedRevision) return false
      const nextDelivery = delivery(current)
      if (JSON.stringify(nextDelivery) === JSON.stringify(current.delivery)) return true
      await this.tasks().put(taskId, {
        ...current,
        revision: current.revision + 1,
        updatedAt: timestamp(),
        delivery: nextDelivery,
      })
      this.emitChanged()
      return true
    })
  }

  private currentArtifactNotice(task: TaskRecord, session: Agent['session']): string | undefined {
    if (task.status !== 'completed' || task.silent || task.parentSessionId !== session.id) return
    if (task.delivery?.state === 'delivered') return task.delivery.messageId
    const accepted = this.acceptedDeliveries.get(task.id)
    if (task.delivery?.state === 'pending' && accepted?.session.deref() === session) return accepted.messageId
  }

  private artifactWorkspace(task: TaskRecord): string | undefined {
    const conv = this.conversationById(task.conversationId)
    if (conv?.lastTaskId === task.id && !conv.activeTaskId) return conv.workspaceDir
  }

  private async confirmWorkerPresentation(session: Agent['session'], event: Presented, turnStart: number): Promise<void> {
    const core = requireInteractionCore(this.hostCtx)
    if (!core.confirmDelivery) return
    const sessionId = String(session.id)
    const notices = workerNoticeIds(await session.readEvents(SessionLogOffset(turnStart), SessionLogOffset(event.seq)))
    if (!notices.size) return
    const tasks = [...this.tasks().entries()].map(([, task]) => task).filter(task =>
      task.settlement?.artifacts?.length && notices.has(this.currentArtifactNotice(task, session) ?? ''))
    if (!tasks.length) return
    const paths = await presentedPaths(event.data.files)
    for (const task of tasks) {
      const settlement = task.settlement
      const workspace = this.artifactWorkspace(task)
      if (!workspace || !settlement?.artifacts) continue
      const candidates = await Promise.all(settlement.artifacts.map(async artifact => {
        const index = paths.get(artifact.canonicalPath)
        return index !== undefined && (artifact.presentation?.seq ?? -1) < event.seq
          && await matchesWorkerArtifact(artifact, workspace) ? [artifact.deliveryId, index] as const : undefined
      }))
      const verified = new Map(candidates.filter(entry => entry !== undefined))
      if (!verified.size) continue
      await this.serialize(async () => {
        const current = this.taskById(task.id)
        if (!current || current.settlement?.executionId !== settlement.executionId
          || workspace !== this.artifactWorkspace(current) || !notices.has(this.currentArtifactNotice(current, session) ?? '')) return
        const conv = this.conversationById(current.conversationId)
        const next = current.settlement.artifacts.map(artifact => {
          const fileIndex = verified.get(artifact.deliveryId)
          if (fileIndex === undefined || conv?.childSessionId !== artifact.sourceSessionId
            || (artifact.presentation?.seq ?? -1) >= event.seq) return artifact
          const presentation = { sessionId, callId: event.data.callId, fileIndex, seq: event.seq }
          const artifactId = createHash('sha256').update(JSON.stringify([
            task.id, settlement.executionId, artifact.path, artifact.sha256,
          ])).digest('hex')
          return core.confirmDelivery!(artifact.sourceSessionId, artifact.deliveryId, {
            presentationSessionId: sessionId, callId: presentation.callId, fileIndex, artifactId,
          }) ? { ...artifact, presentation } : artifact
        })
        if (next.some((entry, index) => entry !== current.settlement.artifacts[index])) {
          await this.tasks().put(current.id, { ...current, settlement: { ...current.settlement, artifacts: next } })
        }
      })
    }
  }

  private async deliverPendingTask(taskId: string): Promise<void> {
    const inFlightRevision = this.delivering.get(taskId)
    if (inFlightRevision !== undefined) {
      if (this.taskById(taskId)?.revision !== inFlightRevision) this.deliveryRerun.add(taskId)
      return
    }
    const task = this.taskById(taskId)
    if (!task || task.silent || task.delivery?.state !== 'pending' || this.conversationById(task.conversationId)?.archivedAt) {
      this.acceptedDeliveries.delete(taskId)
      return
    }
    if (!isTerminal(task.status)) return
    const revision = task.revision
    const clearPending = async () => {
      if (await this.patchDelivery(taskId, revision, () => undefined)) this.acceptedDeliveries.delete(taskId)
    }
    if (!deliveryEnabledFor(this.deliveryToggles(), task.status)) {
      // 设置页已关闭该状态的投递：清掉存量 pending（不补投），状态本身已持久化、roster/看板照常可见。
      await clearPending()
      return
    }
    this.delivering.set(taskId, revision)
    try {
      const payloadKey = createHash('sha256').update(JSON.stringify([
        task.status, task.endedAt, task.subject, task.result, task.artifacts, task.uiRef, task.error, task.reasonCode,
      ])).digest('hex')
      const previous = this.acceptedDeliveries.get(taskId)
      const accepted = previous?.payloadKey === payloadKey ? previous : undefined
      const receipt = accepted?.flushed ? accepted : await this.withAgent(task.parentSessionId, async (agent) => {
        if (this.taskById(taskId)?.revision !== revision) {
          this.deliveryRerun.add(taskId)
          return
        }
        if (!deliveryEnabledFor(this.deliveryToggles(), task.status)) {
          await clearPending()
          return
        }
        let delivery = accepted
        if (delivery?.session.deref() !== agent.session) {
          const conv = this.conversationById(task.conversationId)
          if (conv?.archivedAt) return
          if (task.uiRef && (!conv || !requireInteractionCore(this.hostCtx).grantDisplay(conv.childSessionId, task.uiRef, task.parentSessionId))) {
            throw new Error('Core 展示授权失败')
          }
          const message = createUserMessage({
            content: [{ type: 'text', text: deliveryNotice(task, conv, this.schedulesOf(task.conversationId)) }],
            source: { kind: 'orchestrator', form: 'notice', summary: `orchestrator ${task.status}: ${task.subject}`.slice(0, 120) },
          })
          delivery = { payloadKey, session: new WeakRef(agent.session), messageId: String(message.id), flushed: false }
          this.acceptedDeliveries.set(taskId, delivery)
          try { agent.followup(message) }
          catch (error) { this.acceptedDeliveries.delete(taskId); throw error }
        }
        if (!await this.hostCtx.sessions.flush(agent.session)) throw new Error('Session persistence did not acknowledge orchestrator delivery')
        delivery.flushed = true
        return delivery
      })
      if (!receipt) return
      const { messageId } = receipt
      const patched = await this.patchDelivery(taskId, revision, () => ({ state: 'delivered', deliveredAt: timestamp(), messageId }))
      if (patched) this.acceptedDeliveries.delete(taskId)
      else this.deliveryRerun.add(taskId)
    } catch (error) {
      try {
        const patched = await this.patchDelivery(taskId, revision, current => current.delivery?.state === 'pending'
          ? { state: 'pending', attempts: current.delivery.attempts + 1, lastError: String(error) }
          : current.delivery)
        if (!patched) this.deliveryRerun.add(taskId)
      } catch (markError) {
        this.hostCtx.logger.warn(`orchestrator: mark delivery failure ${taskId} failed: ${String(markError)}`)
      }
      this.hostCtx.logger.warn(`orchestrator: deliver ${taskId} failed: ${String(error)}`)
    } finally {
      this.delivering.delete(taskId)
      if (this.deliveryRerun.delete(taskId)) void this.deliverPendingTask(taskId)
    }
  }

  private async recoverDeliveries(): Promise<void> {
    try {
      await this.ready
      for (const [, conv] of this.conversations().entries()) {
        if (!conv.archivePending) continue
        await this.serialize(async () => {
          const current = this.conversationById(conv.id)
          if (current?.archivePending) await this.recoverArchive(current)
        }).catch(error => {
          this.hostCtx.logger.warn(`orchestrator: recover archive ${conv.id} failed: ${String(error)}`)
        })
      }
      const pending = [...this.tasks().entries()]
        .map(([, task]) => task)
        .filter(task => !task.silent
          && task.delivery?.state === 'pending'
          && isTerminal(task.status))
      for (const task of pending) await this.deliverPendingTask(task.id)
    } catch (error) {
      this.hostCtx.logger.warn(`orchestrator: recover deliveries failed: ${String(error)}`)
    }
  }

  /** Recover provisioning records and tasks left live by a process restart. */
  private async recoverRuntimeState(): Promise<void> {
    await this.serialize(async () => {
      const now = timestamp()
      for (const [, stored] of this.conversations().entries()) {
        let conv = stored
        if (stored.archivePending) {
          try {
            await this.recoverArchive(stored)
            conv = this.conversationById(stored.id)!
          } catch (error) {
            // 已提交的原生归档不会再执行，交给定期恢复补写。无法确认时不能跳过启动恢复。
            const registry = this.hostCtx.get('workspaceRegistry')
            if (!registry?.archivedSessionIds.includes(stored.childSessionId as SessionId)) throw error
            this.hostCtx.logger.warn(`orchestrator: defer archive recovery for ${stored.id}: ${String(error)}`)
            continue
          }
        }
        if (conv.archivedAt) continue
        try { this.workerCatalog.validateSavedBinding(conv) }
        catch (error) {
          const reason = String(error)
          this.hostCtx.logger.warn(`orchestrator: cannot recover ${conv.id}: ${reason}`)
          for (const task of this.tasksOf(conv.id)) {
            if (isTerminal(task.status)) continue
            await this.tasks().put(task.id, gateTaskDelivery(failTask(task, reason, now, { reasonCode: 'configuration' }), this.deliveryToggles()))
          }
          await this.conversations().put(conv.id, { ...failConversation(conv, now), activeTaskId: null })
          continue
        }
        const active = conv.activeTaskId ? this.taskById(conv.activeTaskId) : conv.lastTaskId ? this.taskById(conv.lastTaskId) : undefined
        if (!conv.activeTaskId && active?.status !== 'input_required' && active?.status !== 'paused') continue
        if (!active) {
          if (conv.activeTaskId) {
            // Repair a dangling reference left by a crash between cross-table writes.
            const failedConv = { ...failConversation(conv, now), activeTaskId: null }
            await this.conversations().put(failedConv.id, failedConv)
          }
          continue
        }
        if (isTerminal(active.status)) {
          // The task row can reach a terminal state before the conversation row is updated.
          await this.putPair(settleConversation(conv, active, now), active)
          continue
        }

        if (active.status === 'paused') {
          if (conv.activeTaskId !== active.id || conv.state !== 'paused') {
            await this.putPair(pauseConversation(conv, active.id, now))
          }
          continue
        }
        if (active.status === 'input_required') {
          const interrupted = interruptTaskAfterRestart(active, now)
          await this.putPair(settleConversation(conv, interrupted, now), interrupted)
          continue
        }

        if (conv.state === 'provisioning') {
          let persistenceState: 'exists' | 'missing' | 'uncertain' = 'uncertain'
          // Control-flow analysis does not track assignment from the Promise catch callback.
          const stat = await this.hostCtx.sessionPersistence
            .stat(conv.childSessionId as SessionId, { signal: AbortSignal.timeout(PERSISTENCE_STAT_TIMEOUT_MS) })
            .catch(error => {
              persistenceState = isSessionNotFoundError(error) ? 'missing' : 'uncertain'
              return undefined
            })
          if (stat) persistenceState = 'exists'
          if ((persistenceState as string) === 'exists') {
            const interrupted = interruptTaskAfterRestart(active, now)
            await this.putPair(settleConversation(conv, interrupted, now), interrupted)
          } else if ((persistenceState as string) === 'missing') {
            const reason = 'child session was not materialized before restart'
            const nextTask = failTask(active, reason, now)
            const nextConv = failConversation(settleConversation(conv, nextTask, now), now)
            await this.putPair(nextConv, nextTask)
          } else {
            // I/O timeout/permission errors are system obstacles: do not ask a model question, and do not mark a possibly live session failed.
            const nextTask = failTask(
              active,
              '重启后无法确认子会话持久化状态，可能是存储权限或运行时 I/O 暂时不可用。已保留进展；请稍后让我继续重试，若反复出现请重启 Web 后恢复任务',
              now,
              { reasonCode: 'runtime' },
            )
            const nextConv = settleConversation(conv, nextTask, now)
            await this.putPair(nextConv, nextTask)
          }
          continue
        }

        if (isActiveTask(active.status)) {
          const nextTask = interruptTaskAfterRestart(active, now)
          const nextConv = settleConversation(conv, nextTask, now)
          await this.putPair(nextConv, nextTask)
        }
      }
      // 定时 Task 可能与另一个 activeTask 并存；主循环只处理 active/last，其余未完成任务也要恢复。
      for (const [, task] of this.tasks().entries()) {
        if (isTerminal(task.status)) continue
        const conv = this.conversationById(task.conversationId)
        if (conv?.archivedAt || conv?.activeTaskId === task.id) continue
        const interrupted = interruptTaskAfterRestart(task, now)
        await this.tasks().put(task.id, interrupted)
        if (conv && !conv.activeTaskId && conv.lastTaskId === task.id) {
          await this.conversations().put(conv.id, settleConversation(conv, interrupted, now))
        }
      }
      this.emitChanged()
    })
  }
}

export default OrchestratorService
