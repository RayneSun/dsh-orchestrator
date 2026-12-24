import { workerExecutionFixture } from './helpers/worker-execution.ts'
import { WorkerCatalog } from '../src/workers/catalog.ts'
import { describe, expect, it, vi } from 'vitest'
import { OrchestratorService } from '../src/service.ts'
import { createConversation, createTask, type ConversationRecord, type TaskRecord } from '../src/types.ts'

function scheduledMessage(scheduleIds: string[]) {
  const text = scheduleIds.length === 1
    ? `[SCHEDULE REMINDER]\nschedule_id_json: ${JSON.stringify(scheduleIds[0])}\nprompt: 执行`
    : `[SCHEDULE REMINDER BATCH]\nreminders_json: ${JSON.stringify(scheduleIds.map(schedule_id => ({ schedule_id })))}`
  return { source: { kind: 'schedule' }, content: [{ type: 'text', text }] }
}

function createResult(callId: string, scheduleId?: string, isError = false) {
  return { exec: { callId, rootCallId: callId }, result: { isError, value: { id: scheduleId } } }
}

function doneTask(id: string, scheduleIds: string[] = []): TaskRecord {
  return {
    ...createTask({
      id, parentSessionId: 'lead', conversationId: 'conversation', predecessorTaskId: null,
      subject: id, prompt: '定时执行',
    }),
    status: 'completed', result: `${id} 旧结果`, scheduleIds,
    startedAt: '2026-11-12T07:00:00.000Z', endedAt: '2026-11-12T07:00:01.000Z',
    delivery: { state: 'delivered', deliveredAt: '2026-11-12T07:00:02.000Z', messageId: 'old' },
  }
}

function harness(initialTasks: TaskRecord[] = [doneTask('task-a', ['schedule-a'])]) {
  const conversation: ConversationRecord = {
    ...createConversation({ id: 'conversation', childSessionId: 'worker', parentSessionId: 'lead', title: '定时演示' }),
    state: 'idle', lastTaskId: initialTasks[0]?.id ?? null,
  }
  const conversations = new Map([[conversation.id, conversation]])
  const tasks = new Map(initialTasks.map(task => [task.id, task]))
  const tables = { conversations, tasks, schedules: new Map() }
  const service = Object.create(OrchestratorService.prototype)
  const scheduleCatalog = vi.fn(async (): Promise<Array<{ id: string; status: string; target: { kind: string; sessionId?: string } }>> => [])
  Object.assign(service, {
    ready: Promise.resolve(), chain: Promise.resolve(),
    domain: { table: (name: keyof typeof tables) => ({
      entries: () => tables[name].entries(),
      get: (id: string) => tables[name].get(id),
      put: async (id: string, value: never) => { tables[name].set(id, value) },
    }) },
    hostCtx: {
      get: (name: string) => {
        if (name === 'remoteAccess') return { allows: () => true }
        if (name === 'schedule') return { catalog: scheduleCatalog }
      },
      logger: { warn: vi.fn(), info: vi.fn() },
    },
    workerCatalog: new WorkerCatalog(), activeScheduleIds: new Map(),
    todoTimers: new Map(), pendingTodoSteps: new Map(),
    emitChanged: vi.fn(), deliverPendingTask: vi.fn(), queueScheduleMarkSync: vi.fn(),
  })
  const execution = workerExecutionFixture(service)
  const fire = (scheduleIds: string[]) => execution.schedule(scheduledMessage(scheduleIds))
  return { service, ...execution, fire, conversation, conversations, tasks, scheduleCatalog }
}

describe('schedule_create 与 Task 持久关联', () => {
  it('同一 Task 创建多个定时任务时逐个关联并去重', async () => {
    const task = { ...doneTask('task-a'), status: 'running' as const, delivery: undefined }
    const fixture = harness([task])
    fixture.conversations.set('conversation', { ...fixture.conversation, state: 'running', activeTaskId: task.id })
    fixture.dispatch(task.id)
    for (const [callId, scheduleId] of [['call-a', 'schedule-a'], ['call-b', 'schedule-b'], ['call-c', 'schedule-b']] as const) {
      fixture.call('onWorkerSessionEvent', 'worker', { type: 'tool/call', data: { name: 'schedule_create', callId } })
      await fixture.call('bindScheduleCreateResult', createResult(callId, scheduleId))
    }
    expect(fixture.tasks.get(task.id)?.scheduleIds).toEqual(['schedule-a', 'schedule-b'])
  })

  it('创建失败不关联，turn/end 清理未返回的调用', async () => {
    const task = { ...doneTask('task-a', ['schedule-a']), status: 'running' as const }
    const fixture = harness([task])
    fixture.conversations.set('conversation', { ...fixture.conversation, state: 'running', activeTaskId: task.id })
    fixture.dispatch(task.id)
    fixture.call('onWorkerSessionEvent', 'worker', { type: 'tool/call', data: { name: 'schedule_create', callId: 'failed' } })
    await fixture.call('bindScheduleCreateResult', createResult('failed', undefined, true))
    fixture.call('onWorkerSessionEvent', 'worker', { type: 'tool/call', data: { name: 'schedule_create', callId: 'orphan' } })
    await fixture.end()
    expect(fixture.tasks.get(task.id)?.scheduleIds).toEqual(['schedule-a'])
  })

  it('定时轮次无活动 Task 时，新 schedule 关联回本轮唯一来源 Task', async () => {
    const fixture = harness()
    await fixture.fire(['schedule-a'])
    fixture.call('onWorkerSessionEvent', 'worker', { type: 'tool/call', data: { name: 'schedule_create', callId: 'call-b' } })
    await fixture.call('bindScheduleCreateResult', createResult('call-b', 'schedule-b'))
    expect(fixture.tasks.get('task-a')?.scheduleIds).toEqual(['schedule-a', 'schedule-b'])
  })

  it('普通轮次无活动 Task 时不猜测关联到 lastTaskId', async () => {
    const fixture = harness()
    fixture.call('onWorkerSessionEvent', 'worker', { type: 'tool/call', data: { name: 'schedule_create', callId: 'call-b' } })
    await fixture.call('bindScheduleCreateResult', createResult('call-b', 'schedule-b'))
    expect(fixture.tasks.get('task-a')?.scheduleIds).toEqual(['schedule-a'])
  })

  it('定时轮次有其他 activeTask 时仍关联本轮来源 Task', async () => {
    const active = { ...doneTask('task-b', ['schedule-b']), status: 'running' as const }
    const fixture = harness([doneTask('task-a', ['schedule-a']), active])
    fixture.conversations.set('conversation', { ...fixture.conversation, state: 'running', activeTaskId: active.id })
    await fixture.fire(['schedule-a'])
    fixture.call('onWorkerSessionEvent', 'worker', { type: 'tool/call', data: { name: 'schedule_create', callId: 'call-c' } })
    await fixture.call('bindScheduleCreateResult', createResult('call-c', 'schedule-c'))
    expect(fixture.tasks.get('task-a')?.scheduleIds).toEqual(['schedule-a', 'schedule-c'])
    expect(fixture.tasks.get('task-b')?.scheduleIds).toEqual(['schedule-b'])
  })
})

describe('原生日程轮次', () => {
  it.each([[['schedule-a']], [['schedule-a', 'schedule-b']]])('结算工具拒绝独立定时轮次 (%s)', async source => {
    const active = { ...doneTask('task-b', ['schedule-b']), status: 'running' as const }
    const fixture = harness([doneTask('task-a', ['schedule-a']), active])
    fixture.conversations.set('conversation', { ...fixture.conversation, state: 'running', activeTaskId: active.id })
    fixture.fire(source)
    await expect(fixture.call('reportFromWorker', 'completed', { result: '错误归属' }, 'worker')).rejects.toThrow('失效')
    await expect(fixture.call('todoFromWorker', { create: [{ title: '不允许' }] }, 'worker')).rejects.toThrow('失效')
    await fixture.end()
    expect(fixture.tasks.get('task-a')?.result).toBe('task-a 旧结果')
    expect(fixture.tasks.get(active.id)?.status).toBe('running')
    expect(fixture.conversations.get('conversation')?.activeTaskId).toBe(active.id)
    expect(fixture.service.deliverPendingTask).not.toHaveBeenCalled()
  })

  it('批量定时来源归属多个任务时，不猜测新建日程的关联', async () => {
    const fixture = harness([doneTask('task-a', ['schedule-a']), doneTask('task-b', ['schedule-b'])])
    fixture.fire(['schedule-a', 'schedule-b'])
    fixture.event('tool/call', { name: 'schedule_create', callId: 'call' })
    await fixture.call('bindScheduleCreateResult', createResult('call', 'new'))
    expect(fixture.tasks.get('task-a')?.scheduleIds).toEqual(['schedule-a'])
    expect(fixture.tasks.get('task-b')?.scheduleIds).toEqual(['schedule-b'])
  })

  it('重启恢复同时中断当前任务和存量非当前定时待答任务', async () => {
    const waiting = { ...doneTask('task-a', ['schedule-a']), status: 'input_required' as const, delivery: undefined }
    const active = { ...doneTask('task-b', ['schedule-b']), status: 'running' as const, delivery: undefined }
    const fixture = harness([waiting, active])
    fixture.conversations.set('conversation', {
      ...fixture.conversation, state: 'running', activeTaskId: active.id, lastTaskId: active.id,
    })
    await fixture.call('recoverRuntimeState')
    expect(fixture.tasks.get('task-a')?.status).toBe('interrupted')
    expect(fixture.tasks.get('task-b')?.status).toBe('interrupted')
  })
})

describe('看板定时标记投影', () => {
  it('Task 只看自己的活动关联，Conversation 保留所有原生活动 schedule', async () => {
    const legacy = { ...doneTask('task-legacy'), scheduled: true }
    const fixture = harness([doneTask('task-a', ['schedule-a']), doneTask('task-b', ['schedule-b']), legacy])
    fixture.scheduleCatalog.mockResolvedValue([...['schedule-a', 'unlinked'].map(id => ({ id, status: 'active', target: { kind: 'session', sessionId: 'worker' } })),
      { id: 'schedule-b', status: 'active', target: { kind: 'session', sessionId: 'other' } },
      { id: 'schedule-b', status: 'paused', target: { kind: 'session', sessionId: 'worker' } },
      { id: 'schedule-b', status: 'active', target: { kind: 'new' } }])
    await fixture.call('syncScheduleMarks')
    let snapshot = await fixture.service.snapshot({ parentSessionId: 'lead' })
    expect(snapshot.conversations[0].hasActiveSchedule).toBe(true)
    expect(snapshot.tasks.find((task: TaskRecord) => task.id === 'task-a')?.hasActiveSchedule).toBe(true)
    expect(snapshot.tasks.find((task: TaskRecord) => task.id === 'task-b')?.hasActiveSchedule).toBe(false)
    expect(snapshot.tasks.find((task: TaskRecord) => task.id === 'task-legacy')?.hasActiveSchedule).toBe(false)

    fixture.scheduleCatalog.mockResolvedValue([])
    await fixture.call('syncScheduleMarks')
    snapshot = await fixture.service.snapshot({ parentSessionId: 'lead' })
    expect(snapshot.conversations[0].hasActiveSchedule).toBe(false)
    expect(snapshot.tasks.find((task: TaskRecord) => task.id === 'task-a')?.hasActiveSchedule).toBe(false)
  })
})

describe('定时结果覆盖期间的 outbox 并发', () => {
  function deliveryHarness() {
    const task: TaskRecord = {
      ...doneTask('task-a', ['schedule-a']),
      result: '旧结果', revision: 7,
      delivery: { state: 'pending', attempts: 0 },
    }
    const conversation = createConversation({ id: 'conversation', childSessionId: 'worker', parentSessionId: 'lead', title: '定时演示' })
    const tables = {
      conversations: new Map([[conversation.id, conversation]]),
      tasks: new Map([[task.id, task]]),
      schedules: new Map(),
    }
    const service = Object.create(OrchestratorService.prototype)
    const followup = vi.fn<(message: { id: string }) => void>()
    const flush = vi.fn(async () => true)
    const session = {}
    Object.assign(service, {
      chain: Promise.resolve(), delivering: new Map(), deliveryRerun: new Set(), acceptedDeliveries: new Map(),
      domain: { table: (name: keyof typeof tables) => ({
        entries: () => tables[name].entries(),
        get: (id: string) => tables[name].get(id),
        put: async (id: string, value: never) => { tables[name].set(id, value) },
      }) },
      hostCtx: { sessions: { flush }, logger: { warn: vi.fn(), info: vi.fn() } },
      withAgent: async (_id: string, operation: (agent: unknown) => Promise<unknown>) => operation({ followup, session }),
      emitChanged: vi.fn(),
    })
    return { service, task, tasks: tables.tasks, followup, flush, call: (method: string, ...args: unknown[]) => service[method](...args) }
  }

  it('Lead 已接收但首次 flush 未确认时，重试确认同一条消息', async () => {
    const f = deliveryHarness()
    f.flush.mockResolvedValueOnce(false)
    await f.call('deliverPendingTask', f.task.id)
    expect(f.tasks.get(f.task.id)?.delivery).toMatchObject({ state: 'pending', attempts: 1 })
    await f.call('deliverPendingTask', f.task.id)
    expect(f.followup).toHaveBeenCalledTimes(1)
    expect(f.flush).toHaveBeenCalledTimes(2)
    expect(f.tasks.get(f.task.id)?.delivery).toMatchObject({ state: 'delivered', messageId: f.followup.mock.calls[0][0].id })
  })

  it('首条消息已 flush 而编排回写失败时，重试只补回执', async () => {
    const f = deliveryHarness()
    const patchDelivery = f.service.patchDelivery.bind(f.service)
    f.service.patchDelivery = vi.fn().mockRejectedValueOnce(new Error('delivery write failed')).mockImplementation(patchDelivery)
    await f.call('deliverPendingTask', f.task.id)
    expect(f.tasks.get(f.task.id)?.delivery).toMatchObject({ state: 'pending', attempts: 1 })
    f.service.withAgent = vi.fn().mockRejectedValue(new Error('Lead is offline'))
    await f.call('deliverPendingTask', f.task.id)
    expect(f.service.withAgent).not.toHaveBeenCalled()
    expect(f.followup).toHaveBeenCalledTimes(1)
    expect(f.flush).toHaveBeenCalledTimes(1)
    expect(f.tasks.get(f.task.id)?.delivery).toMatchObject({ state: 'delivered', messageId: f.followup.mock.calls[0][0].id })
  })

  it('未确认投递的 Lead Session 被替换后，仍可投递到恢复的会话', async () => {
    const f = deliveryHarness()
    f.flush.mockResolvedValueOnce(false)
    await f.call('deliverPendingTask', f.task.id)
    const recoveredSession = {}
    f.service.withAgent = async (_id: string, operation: (agent: unknown) => Promise<unknown>) => operation({
      followup: f.followup, session: recoveredSession,
    })
    await f.call('deliverPendingTask', f.task.id)
    expect(f.followup).toHaveBeenCalledTimes(2)
    expect(f.flush).toHaveBeenLastCalledWith(recoveredSession)
    expect(f.tasks.get(f.task.id)?.delivery).toMatchObject({ state: 'delivered', messageId: f.followup.mock.calls[1][0].id })
  })

  it('旧 revision 的成功回写不吞掉新 pending，并继续投递最新结果', async () => {
    const fixture = deliveryHarness()
    let release!: (flushed: boolean) => void
    fixture.flush.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const first = fixture.call('deliverPendingTask', fixture.task.id)
    await vi.waitFor(() => expect(fixture.followup).toHaveBeenCalledTimes(1))
    const current = fixture.tasks.get(fixture.task.id)!
    fixture.tasks.set(fixture.task.id, {
      ...current, result: '新结果', revision: current.revision + 1,
      delivery: { state: 'pending', attempts: 0 },
    })
    await fixture.call('deliverPendingTask', fixture.task.id)
    release(true)
    await first
    await vi.waitFor(() => expect(fixture.tasks.get(fixture.task.id)).toMatchObject({ result: '新结果', delivery: { state: 'delivered' } }))
    expect(fixture.followup).toHaveBeenCalledTimes(2)
  })

  it('旧 revision 的失败回写也不增加新结果的 attempts', async () => {
    const fixture = deliveryHarness()
    let rejectFlush!: (error: Error) => void
    fixture.flush.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFlush = reject }))
    const first = fixture.call('deliverPendingTask', fixture.task.id)
    await vi.waitFor(() => expect(fixture.followup).toHaveBeenCalledTimes(1))
    const current = fixture.tasks.get(fixture.task.id)!
    fixture.tasks.set(fixture.task.id, {
      ...current, result: '新结果', revision: current.revision + 1,
      delivery: { state: 'pending', attempts: 0 },
    })
    await fixture.call('deliverPendingTask', fixture.task.id)
    rejectFlush(new Error('旧投递失败'))
    await first
    await vi.waitFor(() => expect(fixture.tasks.get(fixture.task.id)).toMatchObject({ result: '新结果', delivery: { state: 'delivered' } }))
    expect(fixture.followup).toHaveBeenCalledTimes(2)
    const delivery = fixture.tasks.get(fixture.task.id)?.delivery
    expect(delivery && 'attempts' in delivery).toBe(false)
  })

  it('投递状态没有变化时不增加 revision', async () => {
    const fixture = deliveryHarness()
    const revision = fixture.task.revision
    expect(await fixture.call('patchDelivery', fixture.task.id, revision, (current: TaskRecord) => current.delivery)).toBe(true)
    expect(fixture.tasks.get(fixture.task.id)?.revision).toBe(revision)
  })

  it('同 revision 的重复投递请求不触发额外重试', async () => {
    const fixture = deliveryHarness()
    let release!: (flushed: boolean) => void
    fixture.flush.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const first = fixture.call('deliverPendingTask', fixture.task.id)
    await vi.waitFor(() => expect(fixture.followup).toHaveBeenCalledTimes(1))
    await fixture.call('deliverPendingTask', fixture.task.id)
    release(true)
    await first
    await new Promise(resolve => setImmediate(resolve))
    expect(fixture.followup).toHaveBeenCalledTimes(1)
  })
})
