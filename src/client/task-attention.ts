import type { Snapshot } from '../types.ts'
import { indexSnapshot } from './board/projection.ts'

export const BOARD_KIND = 'orchestratorBoard'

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
  if (feed.current && !feed.current.ok && feed.success) listener(feed.success)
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
  let success: SnapshotResult | undefined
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
      if (result.ok) success = result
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
    listeners, refresh, get current() { return current }, get success() { return success },
    dispose() { clearInterval(timer); unsubscribe?.() },
  }
}

interface AttentionSidebar {
  mounted: { getSnapshot(): string | undefined }
  active(): { kind?: string } | undefined
  isExpanded(): boolean
  openTab(kind: string, options: { params: { sessionId: string } }): void
}

function isDispatchedTask(task: Snapshot['tasks'][number]): boolean {
  return task.startedAt !== undefined || task.status === 'running' || task.status === 'input_required'
    || task.status === 'paused' || task.status === 'completed'
}

/** 首份快照建立基线，后续变化只在右栏空闲时唤起看板。 */
export function watchTaskBoard(options: {
  sessionId: string
  orchestrator: SnapshotClient
  remoteEvents: RemoteEvents
  sidebarRight: AttentionSidebar
  canReveal(): boolean
  onUpdate(): void
}): () => void {
  const { sessionId, orchestrator, remoteEvents, sidebarRight, canReveal, onUpdate } = options
  let previous: { updates: Map<string, string>; dispatched: Set<string>; attention: Set<string> } | undefined
  return subscribeBoardSnapshot(orchestrator, remoteEvents, sessionId, result => {
    try {
      if (!result.ok) return
      const tasks = result.value.tasks.filter(isDispatchedTask)
      const dispatched = new Set(tasks.map(task => task.id))
      const { rows } = indexSnapshot(result.value, sessionId)
      const attention = new Set(rows.flatMap(({ latest, pending, status }) => latest && status === 'paused'
        ? [JSON.stringify([latest.id, 'paused', latest.pause?.pausedAt ?? latest.updatedAt])]
        : pending.map(request => JSON.stringify([request.taskId, request.requestId]))))
      const baseline = previous
      const updates = new Map(result.value.tasks.map(t => [t.id, t.updatedAt + ':' + t.status]))
      previous = { updates, dispatched, attention }
      if (!baseline || sidebarRight.mounted.getSnapshot() !== sessionId) return

      const reveal = [...dispatched].some(id => !baseline.dispatched.has(id))
        || [...attention].some(key => !baseline.attention.has(key))
      if (reveal || [...updates].some(([id, value]) => baseline.updates.get(id) !== value)) onUpdate()
      if (!reveal || !canReveal() || sidebarRight.isExpanded() || sidebarRight.active()) return
      sidebarRight.openTab(BOARD_KIND, { params: { sessionId } })
    } catch {
      // 看板正文负责展示读取错误；后台监听不重复弹错。
    }
  }).dispose
}
