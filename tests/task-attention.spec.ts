import { describe, expect, it, vi } from 'vitest'
import { BOARD_KIND, subscribeBoardSnapshot, watchTaskBoard } from '../src/client/task-attention.ts'
import { createConversation, type TaskSnapshot, type TaskStatus } from '../src/types.ts'

function task(status: TaskStatus, requests = status === 'input_required' ? ['req-1'] : [], id = 'task-1'): TaskSnapshot {
  return {
    id, status, parentSessionId: 'session-lead', conversationId: 'work',
    startedAt: status === 'queued' || status === 'failed' ? undefined : '2026-12-11T10:00:00Z',
    pendingRequests: requests.map(requestId => ({ requestId, title: '待答' })),
  } as TaskSnapshot
}

function ok(tasks: TaskSnapshot[]) {
  return { ok: true as const, value: { tasks, conversations: [], schedules: [] } }
}

function view(tasks: TaskSnapshot[]) {
  const activeTaskId = tasks.at(-1)?.id
  return { ok: true as const, value: {
    tasks, schedules: [], conversations: activeTaskId ? [{
      ...createConversation({ id: 'work', childSessionId: 'worker', parentSessionId: 'session-lead', title: '工作' }),
      activeTaskId, hasActiveSchedule: false,
    }] : [],
  } }
}

async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

function createHarness(options?: { expanded?: boolean, activeKind?: string, initial: TaskSnapshot[] }) {
  const snapshot = vi.fn().mockResolvedValueOnce(view(options?.initial ?? []))
  let listener: (() => void) | undefined
  const disposeEvent = vi.fn()
  const sidebarRight = {
    mounted: { getSnapshot: vi.fn(() => 'session-lead') },
    active: vi.fn(() => options?.activeKind ? { kind: options.activeKind } : undefined),
    isExpanded: vi.fn(() => options?.expanded ?? false),
    openTab: vi.fn(),
  }
  const onUpdate = vi.fn()
  const stop = watchTaskBoard({
    sessionId: 'session-lead',
    orchestrator: { snapshot },
    remoteEvents: {
      $on: vi.fn((_event, next) => {
        listener = next
        return disposeEvent
      }),
    },
    sidebarRight,
    canReveal: () => true,
    onUpdate,
  })
  return {
    snapshot,
    sidebarRight,
    onUpdate,
    disposeEvent,
    stop,
    async emit() {
      listener?.()
      await flush()
    },
  }
}

describe('任务看板提醒', () => {
  it('同一主会话共享快照，其他会话独立读取', async () => {
    const result = ok([task('running')])
    const snapshot = vi.fn(async ({ parentSessionId }: { parentSessionId: string }) =>
      parentSessionId === 'lead' ? result : ok([]))
    const client = { snapshot }
    const unsubscribe = vi.fn()
    const events = { $on: vi.fn(() => unsubscribe) }
    const header = vi.fn()
    const board = vi.fn()
    const other = vi.fn()
    const feeds = [
      subscribeBoardSnapshot(client, events, 'lead', header),
      subscribeBoardSnapshot(client, events, 'lead', board),
      subscribeBoardSnapshot(client, events, 'other', other),
    ]
    try {
      await flush()
      expect(snapshot.mock.calls).toEqual([[{ parentSessionId: 'lead' }], [{ parentSessionId: 'other' }]])
      expect(header).toHaveBeenCalledWith(result)
      expect(board).toHaveBeenCalledWith(result)
      expect(other).toHaveBeenCalledWith(ok([]))
      feeds[0].dispose()
      expect(unsubscribe).not.toHaveBeenCalled()
      await feeds[1].refresh()
      expect(header).toHaveBeenCalledTimes(1)
      expect(board).toHaveBeenCalledTimes(2)
    } finally {
      for (const feed of feeds.slice(1)) feed.dispose()
    }
    expect(unsubscribe).toHaveBeenCalledTimes(2)
  })

  it('空闲时每轮新派发唤起看板，排队和启动失败不会触发', async () => {
    const harness = createHarness()
    try {
      const first = task('running')
      const second = task('completed', [], 'task-2')
      harness.snapshot
        .mockResolvedValueOnce(view([task('queued')]))
        .mockResolvedValueOnce(view([task('failed')]))
        .mockResolvedValueOnce(view([first]))
        .mockResolvedValueOnce(view([first, second]))
        .mockResolvedValueOnce(view([first, second]))
      await flush()
      await harness.emit()
      await harness.emit()
      expect(harness.sidebarRight.openTab).not.toHaveBeenCalled()
      await harness.emit()
      expect(harness.sidebarRight.openTab).toHaveBeenCalledOnce()
      await harness.emit()
      await harness.emit()
      expect(harness.sidebarRight.openTab).toHaveBeenCalledTimes(2)
    } finally { harness.stop() }
  })

  it('其他会话位于前台时不打开当前主控的看板', async () => {
    const harness = createHarness()
    try {
      harness.sidebarRight.mounted.getSnapshot.mockReturnValue('session-other')
      harness.snapshot.mockResolvedValueOnce(view([task('input_required')]))
      await flush()
      await harness.emit()
      expect(harness.sidebarRight.openTab).not.toHaveBeenCalled()
    } finally { harness.stop() }
  })

  it('任务新进入待操作时自动展开，重复快照不重复打开', async () => {
    const harness = createHarness({ initial: [task('running')] })
    harness.snapshot
      .mockResolvedValueOnce(view([task('input_required')]))
      .mockResolvedValueOnce(view([task('input_required')]))
    await flush()
    expect(harness.sidebarRight.openTab).not.toHaveBeenCalled()

    await harness.emit()
    expect(harness.sidebarRight.openTab).toHaveBeenCalledOnce()
    expect(harness.sidebarRight.openTab).toHaveBeenCalledWith(BOARD_KIND, {
      params: { sessionId: 'session-lead' },
    })

    await harness.emit()
    expect(harness.sidebarRight.openTab).toHaveBeenCalledOnce()
    harness.stop()
    expect(harness.disposeEvent).toHaveBeenCalledOnce()
  })

  it('新暂停提醒一次，续接使用原卡片且不触发再次派发', async () => {
    const harness = createHarness({ initial: [task('running')] })
    const paused = { ...task('paused'), pause: { reason: '等待处理', instruction: '去原会话', pausedAt: '2026-12-18T06:32:00Z' } }
    try {
      harness.snapshot.mockResolvedValueOnce(view([paused])).mockResolvedValueOnce(view([paused]))
        .mockResolvedValueOnce(view([task('running')]))
      await flush()
      await harness.emit()
      await harness.emit()
      await harness.emit()
      expect(harness.sidebarRight.openTab).toHaveBeenCalledOnce()
    } finally { harness.stop() }
  })

  it('看板已经展开且位于当前页时只保留高亮，不重新聚焦', async () => {
    const harness = createHarness({ expanded: true, initial: [task('running')] })
    harness.snapshot
      .mockResolvedValueOnce(view([task('input_required')]))
    await flush()
    await harness.emit()

    expect(harness.sidebarRight.openTab).not.toHaveBeenCalled()
    harness.stop()
  })

  it('首次加载已有待操作不弹出，新增待操作提醒不抢文件焦点', async () => {
    const harness = createHarness({ expanded: true, activeKind: 'files', initial: [task('input_required')] })
    harness.snapshot
      .mockResolvedValueOnce(view([task('running')]))
      .mockResolvedValueOnce(view([task('input_required')]))
    await flush()
    expect(harness.sidebarRight.openTab).not.toHaveBeenCalled()

    await harness.emit()
    expect(harness.sidebarRight.openTab).not.toHaveBeenCalled()
    await harness.emit()
    expect(harness.sidebarRight.openTab).not.toHaveBeenCalled()
    expect(harness.onUpdate).toHaveBeenCalledTimes(2)
    harness.stop()
  })

  it('任务仍待答时，新增一个 Core 请求也会唤醒看板', async () => {
    const harness = createHarness({ initial: [task('input_required', ['req-1'])] })
    harness.snapshot
      .mockResolvedValueOnce(view([task('input_required', ['req-1', 'req-2'])]))
      .mockResolvedValueOnce(view([task('input_required', ['req-2'])]))
    await flush()
    await harness.emit()
    expect(harness.sidebarRight.openTab).toHaveBeenCalledOnce()
    await harness.emit()
    expect(harness.sidebarRight.openTab).toHaveBeenCalledOnce()
    harness.stop()
  })

  it('历史待答不唤醒看板，当前任务进入待答时唤醒', async () => {
    const current = task('running', [], 'current')
    const harness = createHarness({ initial: [task('running'), current] })
    const historical = task('input_required', ['old'])
    harness.snapshot.mockResolvedValueOnce(view([historical, current]))
      .mockResolvedValueOnce(view([historical, task('input_required', ['new'], current.id)]))
    try {
      await flush()
      await harness.emit()
      expect(harness.sidebarRight.openTab).not.toHaveBeenCalled()
      await harness.emit()
      expect(harness.sidebarRight.openTab).toHaveBeenCalledOnce()
    } finally { harness.stop() }
  })
})
