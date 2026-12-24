import type { ScheduleSnapshot, Snapshot } from '../../types.ts'
import { sortSchedules } from '../schedule-ordering.ts'

export type Conversation = Snapshot['conversations'][number]
export type Question = { sessionId: string; taskId: string; requestId: string; title: string }

const rank = { input_required: 0, paused: 1, failed: 2, running: 3, queued: 4, provisioning: 5, interrupted: 6, completed: 7, idle: 8 }
const cache = new WeakMap<Snapshot, ReturnType<typeof buildIndex>>()

export function indexSnapshot(snapshot: Snapshot, lead: string) {
  const existing = cache.get(snapshot)
  if (existing?.lead === lead) return existing
  const index = buildIndex(snapshot, lead)
  cache.set(snapshot, index)
  return index
}

function buildIndex(snapshot: Snapshot, lead: string) {
  const conversations = new Map(snapshot.conversations.filter(c => c.parentSessionId === lead).map(c => [c.id, c]))
  const tasks = new Map(snapshot.tasks.filter(t => t.parentSessionId === lead).map(t => [t.id, t]))
  const archived = new Map(snapshot.archivedSources?.filter(c => c.parentSessionId === lead).map(c => [c.id, c]))
  const sources = new Map<string, Conversation | NonNullable<Snapshot['archivedSources']>[number] | null>()
  for (const conv of archived.values()) {
    for (const id of conv.messageIds) sources.set(id, sources.has(id) ? null : conv)
  }
  for (const task of tasks.values()) {
    if (task.delivery?.state === 'delivered' && task.delivery.messageId) {
      const conv = conversations.get(task.conversationId)
      const id = task.delivery.messageId
      sources.set(id, sources.has(id) || !conv?.childSessionId ? null : conv)
    }
  }
  const schedules = snapshot.schedules.filter(s => s.parentSessionId === lead)
  const groups = new Map<string, ScheduleSnapshot[]>()
  for (const schedule of schedules) {
    const list = groups.get(schedule.conversationId) ?? []
    list.push(schedule)
    groups.set(schedule.conversationId, list)
  }
  const rows = [...conversations.values()].map(conv => {
    const id = conv.activeTaskId ?? conv.lastTaskId
    const candidate = id ? tasks.get(id) : undefined
    const latest = candidate?.conversationId === conv.id ? candidate : undefined
    const pending = latest?.pendingRequests?.length ? [...new Map(latest.pendingRequests.map(request => [request.requestId, {
      ...request, sessionId: conv.childSessionId, taskId: latest.id,
    }])).values()] : []
    const items = sortSchedules(groups.get(conv.id) ?? [])
    const status = pending.length ? 'input_required' : latest?.status ?? conv.state
    return { conv, latest, pending, items, status, priority: rank[status],
      scheduled: items.some(s => s.status === 'pending'), updated: Date.parse(latest?.updatedAt ?? conv.updatedAt) }
  }).sort((a, b) => a.priority - b.priority || Number(b.scheduled) - Number(a.scheduled)
    || b.updated - a.updated || a.conv.id.localeCompare(b.conv.id))
  return { lead, conversations, tasks, archived, sources, schedules, rows }
}

export function pausedTarget(data: ReturnType<typeof indexSnapshot>, question: Question) {
  const task = data.tasks.get(question.taskId)
  if (task?.status !== 'paused' || task.pauseRequestId !== question.requestId) return
  const conv = data.conversations.get(task.conversationId)
  if (conv?.state === 'paused' && conv.activeTaskId === task.id && conv.childSessionId === question.sessionId) return conv
}

export function timeline(rows: ReturnType<typeof indexSnapshot>['rows'], now: Date) {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7)
  const last = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7)
  const labels = ['优先处理', '本周', '上周', '更早']
  const buckets = rows.map(row => row.priority < 3 ? 0 : row.updated >= +monday ? 1 : row.updated >= +last ? 2 : 3)
  const counts = labels.map(() => 0)
  for (const bucket of buckets) counts[bucket]++
  const inline = buckets.some((bucket, i) => bucket < buckets[i - 1])
  return rows.map((row, i) => {
    const bucket = buckets[i]
    return { ...row, count: counts[bucket], heading: (!inline || !bucket) && bucket !== buckets[i - 1] ? labels[bucket] : '',
      period: inline && bucket ? labels[bucket] : '' }
  })
}
