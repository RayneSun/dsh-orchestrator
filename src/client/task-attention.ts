import type { Snapshot } from '../types.ts'

export const BOARD_KIND = 'orchestratorBoard'
export const BOARD_REVEAL_EVENT = 'orchestrator:board-reveal'

interface AttentionSnapshotClient {
  snapshot(request: { parentSessionId: string }): Promise<
    { ok: true; value: Pick<Snapshot, 'tasks'> } | { ok: false; error?: { message?: string } }
  >
}

interface AttentionSidebar {
  mounted: { getSnapshot(): string | undefined }
  active(): { kind?: string } | undefined
  isExpanded(): boolean
  openTab(kind: string, options: { params: { sessionId: string } }): void
}

export function isDispatchedTask(task: Snapshot['tasks'][number]): boolean {
  return task.startedAt !== undefined || task.status === 'running' || task.status === 'input_required' || task.status === 'completed'
}

export function revealTaskBoard(sidebar: AttentionSidebar, sessionId: string): void {
  sidebar.openTab(BOARD_KIND, { params: { sessionId } })
  window.dispatchEvent(new CustomEvent(BOARD_REVEAL_EVENT, { detail: sessionId }))
}

/** 已派发任务激活入口，新派发和新待答各自触发展开。 */
export function watchTaskBoard(options: {
  sessionId: string
  orchestrator: AttentionSnapshotClient
  remoteEvents: { $on(event: string, listener: () => void): () => void }
  sidebarRight: AttentionSidebar
  onActivation(activated: boolean): void
  onDispatch(): void
}): () => void {
  const { sessionId, orchestrator, remoteEvents, sidebarRight, onActivation, onDispatch } = options
  let previous: { dispatched: Set<string>; requests: Set<string> } | undefined
  let disposed = false
  let loading = false
  let refreshPending = false

  const refresh = async (): Promise<void> => {
    try {
      const result = await orchestrator.snapshot({ parentSessionId: sessionId })
      if (disposed || result.ok !== true) return
      const tasks = result.value.tasks.filter(isDispatchedTask)
      const dispatched = new Set(tasks.map(task => task.id))
      const requests = new Set(tasks.flatMap(task =>
        task.pendingRequests?.map(request => JSON.stringify([task.id, request.requestId])) ?? []))
      const baseline = previous
      previous = { dispatched, requests }
      const activated = dispatched.size > 0
      if (!baseline || activated !== (baseline.dispatched.size > 0)) onActivation(activated)
      if (!baseline || sidebarRight.mounted.getSnapshot() !== sessionId) return

      if ([...dispatched].some(id => !baseline.dispatched.has(id))) return onDispatch()
      if (![...requests].some(key => !baseline.requests.has(key))) return

      let boardVisible = false
      try {
        boardVisible = sidebarRight.isExpanded() && sidebarRight.active()?.kind === BOARD_KIND
      } catch {
        // 状态不可读时仍尝试打开，打开失败由下面的边界兜底。
      }
      if (!boardVisible) sidebarRight.openTab(BOARD_KIND, { params: { sessionId } })
    } catch {
      // 看板正文负责展示读取错误；后台监听不重复弹错。
    }
  }

  const load = async (): Promise<void> => {
    refreshPending = true
    if (loading) return
    loading = true
    while (refreshPending && !disposed) {
      refreshPending = false
      await refresh()
    }
    loading = false
  }

  void load()
  const timer = setInterval(() => { void load() }, 5000)
  let disposeEvent: (() => void) | undefined
  try {
    disposeEvent = remoteEvents.$on('commands/change', () => { void load() })
  } catch {
    // 轮询作为事件不可用时的兜底。
  }
  return () => {
    disposed = true
    clearInterval(timer)
    disposeEvent?.()
  }
}
