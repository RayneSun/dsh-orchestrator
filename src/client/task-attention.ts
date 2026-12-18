import type { Snapshot } from '../types.ts'

export const BOARD_KIND = 'orchestratorBoard'
export const BOARD_REVEAL_EVENT = 'orchestrator:board-reveal'

type SnapshotResult = { ok: true; value: Snapshot } | { ok: false; error?: { message?: string } }
interface SnapshotClient {
  snapshot(request: { parentSessionId: string }): Promise<SnapshotResult>
}
type RemoteEvents = { $on(event: string, listener: () => void): () => void }
type SnapshotListener = (result: SnapshotResult) => void

const snapshots = new WeakMap<SnapshotClient, Map<string, ReturnType<typeof watchSnapshot>>>()

/** The header and the open board share one scoped RPC, event subscription and reconnect poll. */
export function subscribeBoardSnapshot(client: SnapshotClient, events: RemoteEvents, sessionId: string, listener: SnapshotListener) {
  const sessions = snapshots.get(client) ?? new Map()
  snapshots.set(client, sessions)
  const feed = sessions.get(sessionId) ?? watchSnapshot(client, events, sessionId)
  sessions.set(sessionId, feed)
  feed.listeners.add(listener)
  if (feed.current) listener(feed.current)
  return {
    refresh: feed.refresh,
    dispose() {
      feed.listeners.delete(listener)
      if (feed.listeners.size) return
      sessions.delete(sessionId)
      feed.dispose()
    },
  }
}

function watchSnapshot(client: SnapshotClient, events: RemoteEvents, parentSessionId: string) {
  const listeners = new Set<SnapshotListener>()
  let current: SnapshotResult | undefined
  let loading = false
  let pending = false
  async function refresh() {
    pending = true
    if (loading) return
    loading = true
    while (pending && listeners.size) {
      pending = false
      const result = await Promise.resolve().then(() => client.snapshot({ parentSessionId })).catch(error =>
        ({ ok: false as const, error: { message: error instanceof Error ? error.message : String(error) } }))
      current = result
      for (const listener of listeners) listener(result)
    }
    loading = false
  }
  let unsubscribe: (() => void) | undefined
  try { unsubscribe = events.$on('commands/change', refresh) }
  catch { /* Polling also covers disconnections. */ }
  const timer = setInterval(refresh, 5000)
  queueMicrotask(refresh)
  return {
    listeners, refresh, get current() { return current },
    dispose() { clearInterval(timer); unsubscribe?.() },
  }
}

interface AttentionSidebar {
  mounted: { getSnapshot(): string | undefined }
  active(): { kind?: string } | undefined
  isExpanded(): boolean
  openTab(kind: string, options: { params: { sessionId: string } }): void
}

export function isDispatchedTask(task: Snapshot['tasks'][number]): boolean {
  return task.startedAt !== undefined || task.status === 'running' || task.status === 'input_required'
    || task.status === 'paused' || task.status === 'completed'
}

export function revealTaskBoard(sidebar: AttentionSidebar, sessionId: string): void {
  sidebar.openTab(BOARD_KIND, { params: { sessionId } })
  window.dispatchEvent(new CustomEvent(BOARD_REVEAL_EVENT, { detail: sessionId }))
}

/** 已派发任务激活入口，新派发和新待答各自触发展开。 */
export function watchTaskBoard(options: {
  sessionId: string
  orchestrator: SnapshotClient
  remoteEvents: RemoteEvents
  sidebarRight: AttentionSidebar
  onActivation(activated: boolean): void
  onDispatch(): void
}): () => void {
  const { sessionId, orchestrator, remoteEvents, sidebarRight, onActivation, onDispatch } = options
  let previous: { dispatched: Set<string>; attention: Set<string> } | undefined
  return subscribeBoardSnapshot(orchestrator, remoteEvents, sessionId, result => {
    try {
      if (!result.ok) return
      const tasks = result.value.tasks.filter(isDispatchedTask)
      const dispatched = new Set(tasks.map(task => task.id))
      const attention = new Set(tasks.flatMap(task => task.status === 'paused'
        ? [JSON.stringify([task.id, 'paused', task.pause?.pausedAt ?? task.updatedAt])]
        : task.pendingRequests?.map(request => JSON.stringify([task.id, request.requestId])) ?? []))
      const baseline = previous
      previous = { dispatched, attention }
      const activated = dispatched.size > 0
      if (!baseline || activated !== (baseline.dispatched.size > 0)) onActivation(activated)
      if (!baseline || sidebarRight.mounted.getSnapshot() !== sessionId) return

      if ([...dispatched].some(id => !baseline.dispatched.has(id))) return onDispatch()
      if (![...attention].some(key => !baseline.attention.has(key))) return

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
  }).dispose
}
