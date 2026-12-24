import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workerExecutionFixture } from './helpers/worker-execution.ts'
import { WorkerCatalog, WORKER_PRESET } from '../src/workers/catalog.ts'
import { describe, expect, it, vi } from 'vitest'
import { OrchestratorService } from '../src/service.ts'
import { activateConversation, pauseTask } from '../src/state-machine.ts'
import { createConversation, createTask, taskSchema, taskTodoInputSchema, type ConversationRecord, type TaskRecord } from '../src/types.ts'
import { taskPausedEvent } from '../src/interaction.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

const dispatchReminder = '本次任务由司南分发，你需要积极使用 `task_*` 工具汇报进度及最终结果。'

it('创建 Worker 时先挂载预设，而不只写入 session header', async () => {
  const mount = vi.fn(async () => ({ id: 'may-orchestrator-worker' }))
  const select = vi.fn()
  const create = vi.fn(async (options: { setup: (ctx: object) => Promise<void> }) => {
    await options.setup({})
    return { agent: { session: { id: 'worker' }, model: { current: () => undefined, select } } }
  })
  const service = Object.create(OrchestratorService.prototype)
  Object.assign(service, {
    hostCtx: {
      agents: { withoutInitiator: (run: () => Promise<void>) => run(), create },
      agentPresets: { mount },
      sessionTitle: { get: () => undefined, rename: vi.fn() },
    },
    workerModelOptions: vi.fn(async () => ({})),
    syncedTitles: new Map(),
  })
  await service.createWorkerAgent('worker', '/tmp/worker', {}, '测试', { type: 'common', preset: WORKER_PRESET })
  expect(create).toHaveBeenCalledWith(expect.objectContaining({
    meta: { cwd: '/tmp/worker', agentPreset: 'may-orchestrator-worker' },
    setup: expect.any(Function),
  }))
  expect(mount).toHaveBeenCalledWith({}, 'may-orchestrator-worker')
  const selection = { provider: 'test-provider', model: 'test-model' }
  await service.createWorkerAgent('special', '/tmp/special', { model: { current: () => selection } }, '设计', { type: 'test-design', preset: 'design-agent' })
  expect(create.mock.lastCall?.[0]).toMatchObject({ meta: { cwd: '/tmp/special', agentPreset: 'design-agent' } })
  expect(create.mock.lastCall?.[0]).not.toHaveProperty('agentOptions')
  expect(mount).toHaveBeenLastCalledWith({}, 'design-agent')
  expect(select).toHaveBeenCalledOnce()
  expect(select).toHaveBeenCalledWith(selection)
})

function harness() {
  const conversation = activateConversation(createConversation({
    id: 'conversation', childSessionId: 'worker', parentSessionId: 'lead', title: '演示',
  }), 'task')
  const task = { ...createTask({
    id: 'task', conversationId: conversation.id, parentSessionId: 'lead', predecessorTaskId: null,
    subject: '演示', prompt: '执行',
  }), status: 'running' as const, scheduleIds: ['schedule'] }
  const conversations = new Map<string, ConversationRecord>([[conversation.id, conversation]])
  const tasks = new Map<string, TaskRecord>([[task.id, task]])
  const tables = { conversations, tasks, schedules: new Map() }
  const service = Object.create(OrchestratorService.prototype)
  const scheduleList = vi.fn(async () => [])
  Object.assign(service, {
    ready: Promise.resolve(), chain: Promise.resolve(),
    domain: { table: (name: keyof typeof tables) => ({
      entries: () => tables[name].entries(),
      get: (id: string) => tables[name].get(id),
      put: async (id: string, value: never) => { tables[name].set(id, value) },
      delete: async (id: string) => tables[name].delete(id),
    }) },
    hostCtx: {
      agentPresets: { resolve: async (id: string) => ({ id }), composedPreset: () => WORKER_PRESET },
      get: (name: string) => name === 'schedule' ? { list: scheduleList } : undefined,
      logger: { warn: vi.fn(), info: vi.fn() },
    },
    workerCatalog: new WorkerCatalog(),
    activeScheduleIds: new Map(), pendingScheduleCalls: new Map(),
    emitChanged: vi.fn(), deliverPendingTask: vi.fn(), queueScheduleMarkSync: vi.fn(),
    withAgent: async (_id: string, operation: (agent: unknown) => Promise<unknown>) => operation({ options: {}, session: { header: { agentPreset: WORKER_PRESET } }, model: { current: () => undefined } }),
    interruptWorker: vi.fn(), deliverToWorker: vi.fn(), renameWorkerSession: vi.fn(),
  })
  const execution = workerExecutionFixture(service)
  execution.dispatch(task.id)
  return { service, ...execution, conversation, task, conversations, tasks, tables, scheduleList }
}

describe('子会话永久归档', () => {
  function setup() {
    const f = harness()
    const archivedSessionIds: string[] = []
    const archiveSession = vi.fn(async (id: string) => { archivedSessionIds.push(id) })
    const scheduled = new Map<string, string>()
    const allows = vi.fn((_target: { id: string }) => true)
    const services = {
      workspaceRegistry: { archivedSessionIds, archiveSession },
      schedule: { catalog: async () => [...scheduled].map(([sessionId, status]) => ({ target: { sessionId }, status })) },
      remoteAccess: { allows },
    }
    Object.assign(f.tables, { bindings: new Map([['lead', { sessionId: 'lead' }]]) })
    f.service.hostCtx.get = (name: keyof typeof services) => services[name]
    f.service.hostCtx.agents = { get: () => undefined }
    f.service.hostCtx.sessionPersistence = { stat: async () => ({}) }
    const request = { parentSessionId: 'lead', conversationId: f.conversation.id, revision: f.conversation.revision }
    const ended = (id: string, days: number) => {
      const endedAt = new Date(Date.now() - days * 86_400_000).toISOString()
      const conv = { ...f.conversation, id, childSessionId: id, activeTaskId: null, state: 'idle' as const, lastTaskId: id }
      const task = { ...f.task, id, conversationId: id, endedAt, status: 'completed' as const }
      f.conversations.set(id, conv)
      f.tasks.set(id, task)
      return { conv, task }
    }
    return { ...f, request, allows, archiveSession, archivedSessionIds, scheduled, ended }
  }

  it('手动确认须同时有两个会话的权限和当前版本，强制停止后不可再派发或回投', async () => {
    const f = setup()
    f.allows.mockReturnValueOnce(true).mockReturnValueOnce(false)
    await expect(f.service.archiveConversation(f.request)).rejects.toThrow('无法访问')
    await expect(f.service.archiveConversation({ ...f.request, revision: -1 })).rejects.toThrow('已变化')
    expect(f.archiveSession).not.toHaveBeenCalled()
    f.tasks.set('old', { ...f.task, id: 'old', status: 'completed', delivery: { state: 'pending', attempts: 0 } })
    f.tasks.set('done', { ...f.task, id: 'done', status: 'completed', delivery: {
      state: 'delivered', messageId: 'message', deliveredAt: new Date().toISOString(),
    } })
    f.tables.schedules.set('todo', { conversationId: 'conversation', parentSessionId: 'lead', status: 'pending' })
    await f.service.archiveConversation(f.request)
    expect(f.archiveSession).toHaveBeenCalledExactlyOnceWith('worker', { stopActivity: true })
    expect(f.tracker.active()).toBeUndefined()
    expect(f.tasks.get('task')?.status).toBe('interrupted')
    expect(f.tasks.get('task')?.delivery).toBeUndefined()
    expect(f.tasks.get('old')?.delivery).toBeUndefined()
    expect(f.service.conversationCandidates('lead')).toEqual([])
    expect(await f.service.snapshot({ parentSessionId: 'lead' })).toMatchObject({
      conversations: [], tasks: [], schedules: [{ conversationTitle: '演示' }],
      archivedSources: [{ id: 'conversation', messageIds: ['message'] }],
    })
    await expect(f.service.provisionDispatch({ conversationId: 'conversation' }, {}, 'lead')).rejects.toThrow('永久归档')
    await f.service.archiveConversation(f.request)
    expect(f.archiveSession).toHaveBeenCalledOnce()
    expect(f.service.deliverPendingTask).not.toHaveBeenCalled()
  })

  it('原生失败撤销意图，批量归档逐项检查归属并返回结果', async () => {
    const f = setup()
    f.ended('other', 20).conv.parentSessionId = 'elsewhere'
    f.ended('ok', 15)
    f.archiveSession.mockRejectedValueOnce(new Error('拒绝'))
    const result = await f.service.archiveBatch('lead', ['conversation', 'other', 'ok'])
    expect(result).toMatchObject({ archived: ['ok'], skipped: [{ error: '拒绝' }, { conversationId: 'other' }] })
    expect(f.conversations.get('conversation')).toEqual(f.conversation)
    expect(f.tasks.get('task')).toEqual(f.task)
    expect(f.archivedSessionIds).toEqual(['ok'])
  })

  it('自动归档在二次核对定时任务期间被取消时，不写入归档意图', async () => {
    const f = setup()
    f.ended('old', 30)
    const batch = await f.service.archiveReview()
    const controller = new AbortController()
    const schedule = f.service.hostCtx.get('schedule')
    vi.spyOn(schedule, 'catalog').mockImplementationOnce(async () => {
      controller.abort()
      return []
    })
    await expect(f.service.archiveBatch('lead', ['old'], batch, controller.signal)).rejects.toThrow()
    expect(f.archiveSession).not.toHaveBeenCalled()
    expect(f.conversations.get('old')?.archivedAt).toBeUndefined()
  })

  it('归档意图落盘时取消，撤回意图并保留原任务', async () => {
    const f = setup()
    const controller = new AbortController()
    const put = f.conversations.set.bind(f.conversations)
    vi.spyOn(f.conversations, 'set').mockImplementationOnce((id, record) => {
      const result = put(id, record)
      controller.abort()
      return result
    })
    await expect(f.service.archiveBatch('lead', ['conversation'], undefined, controller.signal)).rejects.toThrow()
    expect(f.archiveSession).not.toHaveBeenCalled()
    expect(f.conversations.get('conversation')).toEqual(f.conversation)
    expect(f.tasks.get('task')).toEqual(f.task)
  })

  it('原生已归档但收尾写入失败时仍可启动，后续重试只补齐本地记录', async () => {
    const f = setup()
    f.conversations.set('conversation', { ...f.conversation, archivedAt: new Date().toISOString(), archivePending: true })
    f.archivedSessionIds.push('worker')
    vi.spyOn(f.tasks, 'set').mockImplementationOnce(() => { throw new Error('临时不可写') })
    await f.service.recoverRuntimeState()
    expect(f.conversations.get('conversation')?.archivePending).toBe(true)
    expect(f.service.hostCtx.logger.warn).toHaveBeenCalledOnce()
    await f.service.recoverDeliveries()
    expect(f.conversations.get('conversation')?.archivePending).toBeUndefined()
    expect(f.tasks.get('task')?.status).toBe('interrupted')
    expect(f.archiveSession).not.toHaveBeenCalled()
  })

  it('单个归档暂时无法恢复时，其他会话的待投递结果仍会重试', async () => {
    const f = setup()
    f.conversations.set('conversation', { ...f.conversation, archivedAt: new Date().toISOString(), archivePending: true })
    f.service.recoverArchive = vi.fn().mockRejectedValueOnce(new Error('归档记录写入失败'))
    const { task } = f.ended('other', 1)
    task.delivery = { state: 'pending', attempts: 0 }
    await f.service.recoverDeliveries()
    expect(f.service.deliverPendingTask).toHaveBeenCalledExactlyOnceWith('other')
    expect(f.service.hostCtx.logger.warn).toHaveBeenCalledOnce()
  })

  it('看板和日程写入都校验访问范围，受限子会话的历史来源和待办也不返回', async () => {
    const f = setup()
    f.tables.schedules.set('todo', { id: 'todo', conversationId: 'conversation', parentSessionId: 'lead', status: 'pending' })
    f.allows.mockImplementation(({ id }) => id === 'lead')
    const request = { parentSessionId: 'lead' }
    expect(await f.service.snapshot(request)).toEqual({ conversations: [], tasks: [], schedules: [] })
    await expect(f.service.setScheduleStatus({ scheduleId: 'todo', status: 'done' })).rejects.toThrow('无法访问')
    expect(f.tables.schedules.get('todo').status).toBe('pending')
    f.allows.mockReturnValue(false)
    await expect(f.service.snapshot(request)).rejects.toThrow('无法访问')
  })

  it.each([true, false])('启动时按原生归档状态 %s 收尾，未提交的恢复正常中断流程', async committed => {
    const f = setup()
    f.conversations.set('conversation', { ...f.conversation, archivedAt: new Date().toISOString(), archivePending: true })
    if (committed) f.archivedSessionIds.push('worker')
    await f.service.recoverRuntimeState()
    const conv = f.conversations.get('conversation')!
    expect(!!conv.archivedAt).toBe(committed)
    expect(conv.archivePending).toBeUndefined()
    expect(f.tasks.get('task')?.status).toBe('interrupted')
    expect(f.archiveSession).not.toHaveBeenCalled()
  })

  it('只用末次任务结束时间，按近到远列出全部候选并在提交前重验，维护不能强停', async () => {
    const f = setup()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    try {
      f.ended('old', 60)
      f.ended('recent', 16)
      f.ended('boundary', 15)
      f.ended('changed', 17)
      f.ended('missing', 80).task.endedAt = undefined
      f.ended('outbox', 30)
      f.tasks.set('outbox', { ...f.tasks.get('outbox')!, delivery: { state: 'pending', attempts: 0 } })
      f.ended('todo', 30)
      f.tables.schedules.set('todo', { conversationId: 'todo', status: 'pending' })
      for (const status of ['active', 'paused']) {
        f.ended(status, 22)
        f.scheduled.set(status, status)
      }
      for (const status of ['paused', 'input_required', 'running', 'queued'] as const) {
        const { task } = f.ended('live-' + status, 70)
        f.tasks.set(task.id, { ...task, status })
      }
      const batch = await f.service.archiveReview()
      const rows = JSON.parse(batch.text.split('\n')[1])
      expect(rows.map(row => row.conversationId)).toEqual(['recent', 'changed', 'old'])
      f.scheduled.set('recent', 'active')
      f.conversations.get('changed')!.revision++
      const result = await f.service.archiveBatch('lead', ['conversation', 'recent', 'changed', 'old'], batch)
      expect(result.archived).toEqual(['old'])
      expect(result.skipped).toHaveLength(3)
      expect(f.archiveSession).toHaveBeenCalledExactlyOnceWith('old', { stopActivity: false })
      f.service.configRefs = { forgetDay: { get: () => 10 } }
      expect((await f.service.archiveReview()).candidates.has('boundary')).toBe(true)
    } finally { clock.mockRestore() }
  })
})

describe('Worker 轮次结束结算', () => {
  it('只有已暂停任务在重启后保留活动任务和续接凭据，并补齐会话状态', async () => {
    const f = harness()
    const at = '2026-12-18T06:32:00.000Z'
    const paused = pauseTask(f.task, { reason: '等待调整', instruction: '返回原会话' },
      { eventId: 'evt', queuedMessageIds: ['before-pause'] }, at)
    f.tasks.set(paused.id, paused)
    await f.service.recoverRuntimeState()
    expect(f.tasks.get(paused.id)).toEqual(paused)
    expect(f.conversations.get(f.conversation.id)).toMatchObject({ state: 'paused', activeTaskId: paused.id })
    expect(f.service.deliverPendingTask).not.toHaveBeenCalled()
  })

  it('暂停前已排队的真人消息和日程不认领原任务', async () => {
    const f = harness()
    const queued = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '之前已发' }] })
    const at = '2026-12-18T06:32:00.000Z'
    const paused = pauseTask(f.task, { reason: '等待调整', instruction: '返回原会话' },
      { eventId: 'evt', queuedMessageIds: [queued.id] }, at)
    f.tasks.set(paused.id, paused)
    await f.service.recoverRuntimeState()
    const continuation = f.service.workerContinuation('worker', f.tracker)
    f.tracker.start(2)
    f.tracker.claim(queued, 2, at, continuation)
    expect(f.tracker.active()).toBeUndefined()
    f.schedule({ source: { kind: 'schedule' }, content: [{ type: 'text', text: '提醒' }] })
    expect(f.tracker.active()?.origin.schedule).toBeDefined()
    expect(f.tracker.active()?.origin.taskId).toBeUndefined()
    expect(f.tasks.get(paused.id)).toEqual(paused)
  })

  it('其他工具调用归档的暂停事件不能替当前轮次结算', async () => {
    const f = harness()
    const execution = f.tracker.active()!
    execution.concludingCalls = new Map([['actual-tool', []]])
    vi.mocked(f.core.read).mockReturnValue({ requests: [],
      updates: [{ callId: 'old-tool', rootCallId: 'old-tool', sessionId: 'worker', eventId: 'old',
        update: { version: 1, status: taskPausedEvent, payload: { requestId: 'r', reason: '暂停', instruction: '继续' } } }] })
    await f.end({ kind: 'completed' })
    expect(f.tasks.get('task')?.status).toBe('failed')
  })

  it('派发交接期间快速结算的任务仍记为已启动', async () => {
    const f = harness()
    f.service.deliverToWorker.mockImplementationOnce(async (_sessionId: string, taskId: string) => {
      const queued = f.tasks.get(taskId)!
      f.tasks.set(taskId, { ...queued, status: 'failed', endedAt: queued.createdAt })
    })
    await expect(f.call('dispatch', { conversationId: 'conversation', subject: '新需求', prompt: '快速任务' },
      { session: { id: 'lead' } })).resolves.toMatchObject({ ok: true })
    const [accepted] = [...f.tasks.values()].filter(task => task.id !== f.task.id)
    expect(accepted).toMatchObject({ status: 'failed', startedAt: accepted.createdAt })
  })

  it('已创建定时任务的派发轮次仍须提交自己的终态', async () => {
    const fixture = harness()
    fixture.scheduleList.mockResolvedValue([{ id: 'schedule' }])
    await fixture.end()
    expect(fixture.tasks.get('task')?.status).toBe('failed')
    expect(fixture.tasks.get('task')?.scheduleIds).toEqual(['schedule'])
    expect(fixture.service.deliverPendingTask).toHaveBeenCalledWith('task')
  })

  it('没有活动定时任务时仍按未提交终态判定失败', async () => {
    const fixture = harness()
    await fixture.end()
    expect(fixture.tasks.get('task')).toMatchObject({ status: 'failed', error: '子会话结束前未提交终态上报' })
    expect(fixture.conversations.get('conversation')).toMatchObject({ state: 'failed', activeTaskId: null })
  })

  it('等待作答时不因活动定时任务保留已结束轮次', async () => {
    const fixture = harness()
    fixture.scheduleList.mockResolvedValue([{ id: 'schedule' }])
    await fixture.question('request-1', '继续吗？')
    await fixture.end()
    expect(fixture.tasks.get('task')).toMatchObject({ status: 'failed', error: '子会话结束前未提交终态上报' })
    expect(fixture.conversations.get('conversation')).toMatchObject({ state: 'failed', activeTaskId: null })
    expect(fixture.tasks.get('task')?.pendingRequests).toBeUndefined()
  })
})

describe('任务模型元数据落库', () => {
  it('终态任务保存本轮最后一次推理的传入与返回模型', async () => {
    const fixture = harness()
    fixture.tracker.active()!.model = { requestedModel: 'moma/auto', responseModel: 'abc' }
    await fixture.call('reportFromWorker', 'completed', { result: '完成' }, 'worker')
    expect(fixture.tasks.get('task')).toMatchObject({ requestedModel: 'moma/auto', responseModel: 'abc' })
  })

})

describe('Core 待答生命周期', () => {
  it('同轮多个请求独立投影，直到最后一个得到答复才回 running', async () => {
    const f = harness()
    await f.question('request-a', '选哪个？')
    await f.question('request-b', '还继续吗？')
    expect(f.tasks.get('task')).toMatchObject({
      status: 'input_required', pendingRequests: [
        { requestId: 'request-a', title: '选哪个？' },
        { requestId: 'request-b', title: '还继续吗？' },
      ],
    })
    await f.question('request-a', '选哪个？', { status: 'answered' })
    expect(f.tasks.get('task')).toMatchObject({ status: 'input_required', pendingRequests: [{ requestId: 'request-b', title: '还继续吗？' }] })
    expect(f.conversations.get('conversation')?.state).toBe('input_required')
    await f.question('request-b', '还继续吗？', { status: 'answered' })
    expect(f.tasks.get('task')?.pendingRequests).toBeUndefined()
    expect(f.tasks.get('task')?.status).toBe('running')
    expect(f.conversations.get('conversation')?.state).toBe('running')
  })

  it('只投影当前受管轮次和所属 Worker 的请求', async () => {
    const f = harness()
    await f.question('unowned', '其他调用', { rootCallId: 'someone-else' })
    await f.question('cross-session', '其他会话', { sessionId: 'someone-else' })
    expect(f.tasks.get('task')?.status).toBe('running')
  })

  it('等待时手动停止结算任务并清理问题投影', async () => {
    const f = harness()
    await f.question('request-a', '继续吗？')
    await f.end({ kind: 'aborted', reason: { kind: 'user' } })
    expect(f.tasks.get('task')?.status).toBe('interrupted')
    expect(f.tasks.get('task')?.pendingRequests).toBeUndefined()
    expect(f.conversations.get('conversation')?.state).toBe('idle')
  })

  it.each([true, false])('重启中断等待任务并将旧作答保留只读：%s', async (hasActiveTask) => {
    const f = harness()
    f.tasks.set('task', { ...f.task, status: 'input_required',
      pendingRequests: [{ requestId: 'old', title: '继续吗？' }],
      questions: [{ id: 'q1', question: '继续吗？' }],
    })
    f.conversations.set('conversation', { ...f.conversation, state: 'input_required', activeTaskId: hasActiveTask ? 'task' : null })
    await f.call('recoverRuntimeState')
    expect(f.tasks.get('task')).toMatchObject({
      status: 'interrupted', delivery: undefined, questions: [{ id: 'q1', question: '继续吗？' }],
    })
    expect(f.tasks.get('task')?.pendingRequests).toBeUndefined()
    expect(f.conversations.get('conversation')).toMatchObject({ state: 'idle', activeTaskId: null })
  })
})

describe('日程先校验再写入', () => {
  it('create 搭配不存在的 update 时不留下新增记录', async () => {
    const fixture = harness()
    const input = taskTodoInputSchema.parse({ create: [{ title: '新增' }], update: [{ id: 'missing', status: 'done' }] })
    await expect(fixture.call('todoFromWorker', input, 'worker')).rejects.toThrow('schedule not found')
    expect(fixture.tables.schedules.size).toBe(0)
  })
})

describe('Worker 目录与恢复', () => {
  it('首次派发保留需求正文并追加上报提醒', async () => {
    const f = harness()
    const cwd = await mkdtemp(join(tmpdir(), 'dsho-dispatch-'))
    const args = { subject: '测试派发', prompt: '  完成任务\n\n    保留原文\n', workspaceName: 'dispatch-test' }
    f.service.createWorkerAgent = vi.fn()
    try {
      const result = await f.call('dispatch', args, { session: { id: 'lead', header: { cwd } } })
      expect(result).toMatchObject({ ok: true, conversationId: expect.any(String) })
      const conv = f.conversations.get(result.conversationId)!
      expect(f.tasks.get(conv.activeTaskId!)?.prompt).toBe(args.prompt)
      expect(f.service.deliverToWorker).toHaveBeenCalledExactlyOnceWith(
        conv.childSessionId, conv.activeTaskId, `# 任务\n${args.prompt}\n\n${dispatchReminder}`, expect.any(String),
      )
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('复用省略 type 与显式 common 都沿用已有工作区和会话', async () => {
    const f = harness()
    for (const type of [undefined, 'common']) {
      await f.call('provisionDispatch', { conversationId: 'conversation', subject: '补充', prompt: '继续', type }, { session: { id: 'lead' } }, 'lead')
      expect(f.conversations.get('conversation')?.type).toBe('common')
      expect(f.conversations.get('conversation')?.childSessionId).toBe('worker')
    }
  })

  it('被移除模式冷恢复明确失败，结算活动任务并保留已有终态 outbox', async () => {
    const f = harness()
    f.conversations.set('conversation', { ...f.conversation, type: 'removed' })
    f.tasks.set('finished', { ...f.task, id: 'finished', status: 'completed', result: '旧结果', delivery: { state: 'pending', attempts: 0 } } as TaskRecord)
    await f.call('recoverRuntimeState')
    expect(f.conversations.get('conversation')).toMatchObject({ type: 'removed', state: 'failed', activeTaskId: null })
    expect(f.tasks.get('task')).toMatchObject({ status: 'failed', reasonCode: 'configuration', error: expect.stringContaining('removed') })
    expect(f.tasks.get('finished')).toMatchObject({ status: 'completed', result: '旧结果', delivery: { state: 'pending' } })
  })

  it('专用 Worker 停用期间重启仍清理待答，重新启用复用原会话及工作区', async () => {
    const f = harness()
    const definition = { type: 'test-design', preset: 'design-agent' }
    const saved = { ...f.conversation, ...definition, state: 'input_required' as const, workspaceDir: '/tmp/design-workspace' }
    f.conversations.set(saved.id, saved)
    f.tasks.set(f.task.id, { ...f.task, status: 'input_required', pendingRequests: [{ requestId: 'old', title: '旧问题' }] })
    f.service.workerCatalog = new WorkerCatalog([{ ...definition, enabled: false }])
    const args = { conversationId: saved.id, subject: '继续设计', prompt: '  完成设计稿\n\n    用户原文\n' }
    const parent = { session: { id: 'lead' } }

    await f.call('recoverRuntimeState')
    expect(f.tasks.get(f.task.id)).toMatchObject({ status: 'interrupted', pendingRequests: undefined, delivery: undefined })
    expect(f.conversations.get(saved.id)).toMatchObject({ state: 'idle', activeTaskId: null })
    await expect(f.call('dispatch', args, parent)).resolves.toMatchObject({ kind: 'error', error: expect.stringContaining('已停用') })
    expect(f.service.deliverToWorker).not.toHaveBeenCalled()
    expect(f.tasks.size).toBe(1)

    f.service.workerCatalog = new WorkerCatalog([definition])
    f.service.hostCtx.agentPresets.composedPreset = () => definition.preset
    f.service.withAgent = vi.fn(async (_id, run) => run({
      options: {}, session: { header: { cwd: saved.workspaceDir, agentPreset: definition.preset } },
    }))
    f.service.createWorkerAgent = vi.fn()
    await f.call('recoverRuntimeState')
    await expect(f.call('dispatch', args, parent)).resolves.toMatchObject({ ok: true, conversationId: saved.id })
    expect(f.conversations.get(saved.id)).toMatchObject({
      type: definition.type, preset: definition.preset, childSessionId: saved.childSessionId, workspaceDir: saved.workspaceDir,
    })
    expect(f.service.withAgent).toHaveBeenCalledWith(saved.childSessionId, expect.any(Function))
    const taskId = f.conversations.get(saved.id)?.activeTaskId
    expect(f.tasks.get(taskId!)?.prompt).toBe(args.prompt)
    expect(f.service.deliverToWorker).toHaveBeenCalledWith(
      saved.childSessionId, taskId, `# 任务\n${args.prompt}\n\n${dispatchReminder}`, expect.any(String),
    )
    expect(f.service.createWorkerAgent).not.toHaveBeenCalled()
  })

  it('配置停用时仍将已改绑的旧预设按配置故障结算', async () => {
    const f = harness()
    f.conversations.set('conversation', { ...f.conversation, type: 'test-design', preset: 'old-preset' })
    f.service.workerCatalog = new WorkerCatalog([{ type: 'test-design', preset: 'new-preset', enabled: false }])
    await f.call('recoverRuntimeState')
    expect(f.conversations.get('conversation')).toMatchObject({ state: 'failed', activeTaskId: null, preset: 'old-preset' })
    expect(f.tasks.get('task')).toMatchObject({ status: 'failed', reasonCode: 'configuration', error: expect.stringContaining('预设绑定不匹配') })
  })
})

describe('改单写入恢复', () => {
  it.each(['后继任务', '旧任务', '会话'] as const)('%s写入失败保留正在待答的旧轮次，允许重试改单', async stage => {
    const f = harness()
    await f.question('old-request', '原问题')
    const previousTask = f.tasks.get('task')
    const previousConversation = f.conversations.get('conversation')
    const previousExecution = f.tracker.active()
    const invalidate = vi.spyOn(f.tracker, 'invalidate')
    const domainTable = f.service.domain.table
    let failOnce = true
    f.service.domain.table = (name: keyof typeof f.tables) => {
      const table = domainTable(name)
      return {
        ...table,
        put: async (id: string, record: unknown) => {
          const write = name === 'conversations' ? '会话' : id === 'task' ? '旧任务' : '后继任务'
          if (failOnce && write === stage) {
            failOnce = false
            throw new Error(`${stage}写入失败`)
          }
          await table.put(id, record)
        },
      }
    }

    const args = { conversationId: 'conversation', subject: '新需求', prompt: '重新做' }
    const parent = { session: { id: 'lead' } }
    await expect(f.call('dispatch', args, parent)).resolves.toMatchObject({ kind: 'error', error: `${stage}写入失败` })
    expect(f.conversations.get('conversation')).toEqual(previousConversation)
    expect([...f.tasks.values()]).toEqual([previousTask])
    expect(f.tracker.active()).toBe(previousExecution)
    expect(invalidate).not.toHaveBeenCalled()
    expect(f.service.interruptWorker).not.toHaveBeenCalled()
    expect(f.service.deliverToWorker).not.toHaveBeenCalled()

    await expect(f.call('dispatch', args, parent)).resolves.toMatchObject({ ok: true })
    expect(f.tasks.get('task')?.status).toBe('interrupted')
    expect(f.conversations.get('conversation')?.activeTaskId).not.toBe('task')
    expect(f.service.deliverToWorker).toHaveBeenCalledTimes(1)
    const revisedText = f.service.deliverToWorker.mock.lastCall?.[2]
    expect(revisedText).toMatch(/^需求已变更，旧任务已停止/)
    expect(revisedText).toContain(`# 任务\n${args.prompt}\n\n${dispatchReminder}`)
  })
})

describe('受管执行代次', () => {
  it('任务已落盘而会话写入失败时，用同一结算重试补齐会话和 outbox', async () => {
    const f = harness()
    const putPair = f.service.putPair.bind(f.service)
    f.service.putPair = vi.fn()
      .mockRejectedValueOnce(new Error('conversation write failed'))
      .mockImplementation(putPair)

    await expect(f.call('reportFromWorker', 'completed', { result: '已完成' }, 'worker')).rejects.toThrow('conversation write failed')
    const saved = f.tasks.get('task')
    expect(saved).toMatchObject({ status: 'completed', delivery: { state: 'pending', attempts: 0 } })
    expect(f.conversations.get('conversation')?.activeTaskId).toBe('task')
    f.event('tool/call', { callId: 'after-write' })
    expect(f.core.revokeExecution).toHaveBeenCalledWith({ sessionId: 'worker', rootCallId: 'after-write' })

    await expect(f.call('reportFromWorker', 'completed', { result: '已完成' }, 'worker')).resolves.toMatchObject({ status: 'completed' })
    expect(f.core.bind).toHaveBeenCalledTimes(1)
    expect(f.tasks.get('task')).toEqual(saved)
    expect(f.conversations.get('conversation')).toMatchObject({ state: 'idle', activeTaskId: null })
    await expect(f.call('reportFromWorker', 'completed', { result: '迟到的不同结果' }, 'worker')).rejects.toThrow('已结算')
    expect(f.tasks.get('task')).toEqual(saved)
  })

  it('已有 Core 待答时，即使看板还未投影也拒绝终态', async () => {
    const f = harness()
    const report = f.call('reportFromWorker', 'completed', { result: '完成' }, 'worker')
    const projection = f.question('open-request', '继续吗？')
    await expect(report).rejects.toThrow('仍有用户请求待答')
    await projection
    expect(f.tasks.get('task')).toMatchObject({ status: 'input_required', pendingRequests: [{ requestId: 'open-request' }] })
    expect(f.core.bind).not.toHaveBeenCalled()
    expect(f.core.revokeExecution).not.toHaveBeenCalled()
  })

  it('终态落盘关闭已有和随后进入的 Core 调用，终态回执可重读', async () => {
    const f = harness()
    const writingTask = Promise.withResolvers<void>()
    const allowWrite = Promise.withResolvers<void>()
    const table = f.service.domain.table
    f.service.domain.table = (name: string) => {
      const original = table(name)
      return name === 'tasks' ? { ...original, put: async (id: string, task: TaskRecord) => {
        writingTask.resolve()
        await allowWrite.promise
        await original.put(id, task)
      } } : original
    }
    const report = f.call('reportFromWorker', 'failed', { error: '测试失败' }, 'worker')
    await writingTask.promise
    const projection = f.question('during-write', '继续吗？')
    expect(f.core.revokeExecution).not.toHaveBeenCalled()
    allowWrite.resolve()
    await expect(report).resolves.toMatchObject({ status: 'failed' })
    await projection
    expect(f.tasks.get('task')).toMatchObject({ status: 'failed', pendingRequests: undefined })
    expect(f.core.revokeExecution).toHaveBeenCalledWith({ sessionId: 'worker', rootCallId: 'during-write' })
    f.event('tool/call', { callId: 'after-settlement' })
    expect(f.core.revokeExecution).toHaveBeenCalledWith({ sessionId: 'worker', rootCallId: 'after-settlement' })
    await expect(f.call('reportFromWorker', 'failed', { error: '测试失败' }, 'worker')).resolves.toMatchObject({ status: 'failed' })
    expect(f.core.bind).toHaveBeenCalledTimes(1)
  })

  it('改单取消失败后旧答案、旧上报及迟到的 turn/end 无法结算新任务', async () => {
    const f = harness()
    const oldExecution = f.tracker.active()!
    await f.question('old-request', '旧问题')
    f.service.interruptWorker.mockRejectedValueOnce(new Error('cancel failed'))
    await expect(f.call('dispatch', { conversationId: 'conversation', subject: '新需求', prompt: '重新做' }, { session: { id: 'lead' } }))
      .resolves.toMatchObject({ ok: true })
    const newTaskId = f.conversations.get('conversation')!.activeTaskId!
    const nextExecution = f.dispatch(newTaskId)
    await expect(f.service.reportFromWorker('completed', { result: '旧结果' }, 'worker', oldExecution, { signal: new AbortController().signal })).rejects.toThrow('失效')
    await f.question('old-request', '旧问题', { rootCallId: 'old-request' })
    expect(f.tasks.get(newTaskId)?.pendingRequests).toBeUndefined()
    f.service.onWorkerSessionEvent('worker', { type: 'turn/end', data: { turn: oldExecution.turn, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
    expect(f.tracker.active()).toBe(nextExecution)
    expect(f.tasks.get(newTaskId)?.status).toBe('running')
    await expect(f.call('reportFromWorker', 'completed', { result: '新结果' }, 'worker')).resolves.toMatchObject({ status: 'completed' })
  })

  it('拒绝其他派发的 UI 引用，并接收同一派发的 UI 引用', async () => {
    const f = harness()
    const uiRef = 'ui_12345678-1234-4234-8234-123456789abc'
    const display = vi.mocked(f.core.resolveDisplay)
    const card = { expanded: { blocks: [{ type: 'genui' }] } }
    display.mockReturnValue({ sessionId: 'worker', callId: 'unrelated', rootCallId: 'unrelated', placement: 'reference', card })
    await expect(f.call('reportFromWorker', 'completed', { result: '结果', uiRef }, 'worker')).rejects.toThrow('当前派发')
    const embedded = { result: ['结果', '', '\x60\x60\x60dsh-ui', uiRef, '\x60\x60\x60'].join('\n') }
    await expect(f.call('reportFromWorker', 'completed', embedded, 'worker')).rejects.toThrow('当前派发')
    f.tracker.active()?.rootCalls.add('create-ui')
    display.mockReturnValue({ sessionId: 'worker', callId: 'create-ui', rootCallId: 'create-ui', placement: 'reference', card })
    await expect(f.call('reportFromWorker', 'completed', { result: '结果', uiRef }, 'worker')).resolves.toMatchObject({ status: 'completed' })
    expect(f.tasks.get('task')?.uiRef).toBe(uiRef)
  })

})

it('从结果围栏还原 Core 引用，先授权再投递且授权失败可重试', async () => {
  const f = harness()
  const uiRef = 'ui_12345678-1234-4234-8234-123456789abc'
  const embed = '\x60\x60\x60dsh-ui\n' + uiRef + '\n\x60\x60\x60'
  f.tracker.active()?.rootCalls.add('create-ui')
  vi.mocked(f.core.resolveDisplay).mockReturnValue({
    sessionId: 'worker', callId: 'create-ui', rootCallId: 'create-ui', placement: 'reference',
    card: { expanded: { blocks: [{ type: 'genui' }] } },
  })
  const push = vi.fn(async () => ({ status: 'accepted' as const, eventId: 'status:1' }))
  vi.mocked(f.core.bind).mockReturnValue({ push })
  await expect(f.call('reportFromWorker', 'completed', { result: '摘要\n\n' + embed }, 'worker'))
    .resolves.toMatchObject({ status: 'completed' })
  expect(f.tasks.get('task')).toMatchObject({ result: '摘要', uiRef, delivery: { state: 'pending' } })
  expect(push).toHaveBeenCalledWith(expect.objectContaining({ payload: { result: '摘要', uiRef } }))
  await expect(f.call('reportFromWorker', 'completed', { result: '摘要', uiRef }, 'worker'))
    .resolves.toMatchObject({ status: 'completed' })
  expect(push).toHaveBeenCalledOnce()

  delete f.service.deliverPendingTask
  Object.assign(f.service, { delivering: new Map(), deliveryRerun: new Set(), acceptedDeliveries: new Map() })
  const followup = vi.fn((_message: { content: [{ text: string }] }) => {
    expect(f.core.grantDisplay).toHaveBeenLastCalledWith('worker', uiRef, 'lead')
  })
  const session = {}
  f.service.withAgent = async (_id: string, operation: (agent: unknown) => Promise<void>) => operation({ followup, session })
  f.service.hostCtx.sessions = { flush: async () => true }
  vi.mocked(f.core.grantDisplay).mockReturnValueOnce(false)
  await f.service.deliverPendingTask('task')
  expect(followup).not.toHaveBeenCalled()
  expect(f.tasks.get('task')?.delivery).toMatchObject({ state: 'pending', attempts: 1 })
  await f.service.deliverPendingTask('task')
  expect(followup).toHaveBeenCalledWith(expect.objectContaining({
    content: [{ type: 'text', text: expect.stringContaining(embed) }],
  }))
  expect(followup.mock.calls[0][0].content[0].text.split(embed)).toHaveLength(2)
  expect(f.tasks.get('task')?.delivery?.state).toBe('delivered')
})

it('恢复旧卡片待投递时只交付正文和制品，保留原卡片供历史读取', async () => {
  const f = harness()
  delete f.service.deliverPendingTask
  Object.assign(f.service, { delivering: new Map(), deliveryRerun: new Set(), acceptedDeliveries: new Map() })
  const card = { items: [{ type: 'text', text: '仅在旧卡片内展示的明细' }] }
  f.conversations.set('conversation', { ...f.conversation, workspaceName: 'review' })
  f.tasks.set('task', taskSchema.parse({
    ...f.task, status: 'completed', result: '旧任务结论', artifacts: ['report.pdf'], card,
    delivery: { state: 'pending', attempts: 0 },
  }))
  const followup = vi.fn<(message: { id: string; content: [{ text: string }] }) => void>()
  f.service.withAgent = async (_id: string, operation: (agent: unknown) => Promise<void>) => operation({ followup, session: {} })
  f.service.hostCtx.sessions = { flush: async () => true }

  await f.service.recoverDeliveries()

  expect(f.core.grantDisplay).not.toHaveBeenCalled()
  expect(followup).toHaveBeenCalledTimes(1)
  const [notice] = followup.mock.calls[0]
  expect(notice.content[0].text).toContain('旧任务结论')
  expect(notice.content[0].text).toContain('review/report.pdf')
  expect(notice.content[0].text).not.toContain('```dsh-ui')
  expect(notice.content[0].text).not.toContain('仅在旧卡片内展示的明细')
  expect(f.tasks.get('task')).toMatchObject({ card, delivery: { state: 'delivered', messageId: notice.id } })
})

it('冷恢复后的专用 Worker 保留原预设和工作区，复用时不刷新 common 模型', async () => {
  const f = harness()
  const saved = {
    ...f.conversation, state: 'running' as const, type: 'test-design', preset: 'design-agent', workspaceDir: '/tmp/design-workspace',
  }
  f.conversations.set(saved.id, saved)
  f.service.workerCatalog = new WorkerCatalog([{ type: 'test-design', preset: 'design-agent' }])
  await f.call('recoverRuntimeState')
  expect(f.conversations.get(saved.id)).toMatchObject({ type: 'test-design', preset: 'design-agent', state: 'idle' })
  f.service.hostCtx.agentPresets.composedPreset = () => 'design-agent'
  f.service.withAgent = vi.fn(async (_id, again) => again({
    options: {}, session: { header: { cwd: saved.workspaceDir, agentPreset: 'design-agent' } },
  }))
  f.service.refreshWorkerModelIfUnavailable = vi.fn()
  const result = await f.call('dispatch', { conversationId: saved.id, subject: '设计稿', prompt: '继续设计' }, { session: { id: 'lead' } })
  expect(result).toMatchObject({ ok: true, conversationId: saved.id })
  expect(f.conversations.get(saved.id)).toMatchObject({
    type: 'test-design', preset: 'design-agent', workspaceDir: saved.workspaceDir, childSessionId: 'worker',
  })
  expect(f.service.refreshWorkerModelIfUnavailable).not.toHaveBeenCalled()
})

it('重启时已创建的 provisioning Worker 恢复为可复用，原任务进入中断', async () => {
  const f = harness()
  expect(f.conversation.state).toBe('provisioning')
  f.service.hostCtx.sessionPersistence = { stat: vi.fn(async () => ({ exists: true })) }
  await f.call('recoverRuntimeState')
  expect(f.tasks.get('task')).toMatchObject({ status: 'interrupted', delivery: undefined })
  expect(f.conversations.get('conversation')).toMatchObject({ state: 'idle', activeTaskId: null })
})
