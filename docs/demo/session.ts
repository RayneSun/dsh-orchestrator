import { createInteractionRuntime } from '@demo-core/src/interaction/runtime.ts'
import { createDemoRequestClient } from '@demo-core/docs/demo/shared-request.ts'
import {
  askUser, DECISION_RENDERER, finishResult, outlineHandoff, parseDecisionAnswer, reportOutlinePause,
} from '@demo-ppt/lib/interaction.mjs'
import {
  activateConversation, awaitingConversation, pauseConversation, pauseTask, resumeTask, settleConversation, transitionTask,
} from '../../src/state-machine.ts'
import { taskPausedEvent, taskPauseInput } from '../../src/interaction.ts'
import { createConversation, createTask, snapshotResultSchema, type ConversationRecord, type TaskRecord } from '../../src/types.ts'

export const leadId = 'demo-main'
export const childId = 'demo-quarterly-report'
export const notesId = 'demo-minutes'
const storageKey = 'orchestrator-board-demo'
const title = '季度经营汇报'
const markdown = '# 季度经营分析\n\n## 第 1 页　经营概况\n\n- 收入、利润及目标完成率\n\n## 第 2 页　业务增长\n\n- 对比各业务线的增长情况\n\n## 第 3 页　下一季度计划\n\n- 重点项目和资源安排'
const steps = [
  { content: '整理经营数据', status: 'completed' as const },
  { content: '生成汇报大纲', status: 'completed' as const },
  { content: '确认汇报大纲', status: 'in_progress' as const },
  { content: '制作演示文稿', status: 'pending' as const },
]

function fresh(waiting: boolean) {
  const at = new Date().toISOString()
  const seed = createConversation({
    id: 'quarterly', childSessionId: childId, parentSessionId: leadId, title,
    workspaceName: 'quarterly-report', workspaceDir: '/demo/quarterly-report',
  })
  const initial = createTask({
    id: 'quarterly-task', conversationId: seed.id, parentSessionId: leadId, predecessorTaskId: null,
    subject: title, prompt: '根据经营数据做一套 8 页汇报 PPT，先确认大纲。',
  })
  const task = transitionTask({
    ...initial, startedAt: new Date(Date.now() - 120_000).toISOString(), progressSteps: steps,
  }, { status: 'input_required', pendingRequests: [] }, at)
  const conv = awaitingConversation({ ...activateConversation(seed, task.id, at), state: 'running' }, at)
  return {
    runId: crypto.randomUUID(),
    task: waiting ? task : pauseTask(task, {
      reason: '等待你调整大纲', instruction: '请在原会话中修改大纲，发送消息后将继续制作。',
    }, { eventId: 'example-pause', queuedMessageIds: [] }, at),
    conv: waiting ? conv : pauseConversation(conv, task.id, at),
    outline: { file: 'outline.md', project: 'quarterly-report', markdown, revision: 1 },
    reply: '',
    scheduleStatus: 'pending' as 'pending' | 'done',
  }
}

type DemoState = ReturnType<typeof fresh>
const demoListeners = new Set<() => void>()
const notify = () => { for (const listener of demoListeners) listener() }
function read(): DemoState | undefined {
  try { return JSON.parse(localStorage.getItem(storageKey) ?? 'null') ?? undefined }
  catch { return undefined }
}
let state = read() ?? fresh(false)
function update(patch: Partial<DemoState>) {
  state = { ...state, ...patch }
  try { localStorage.setItem(storageKey, JSON.stringify(state)) } catch { /* The current tab can still run the demo. */ }
  notify()
}

export const runtime = createInteractionRuntime({
  executionId: 'orchestrator-demo',
  statuses: { [`${taskPausedEvent}@1`]: payload => taskPauseInput.safeParse(payload).error?.message },
  customAnswers: {
    [DECISION_RENDERER]: (answer, data) => {
      try { parseDecisionAnswer(data, answer); return undefined }
      catch (error) { return (error as Error).message }
    },
  },
})
export const coreClient = createDemoRequestClient(runtime, { resolve: () => undefined }, childId)
let currentRequestId: string | undefined

async function openQuestion() {
  const runId = state.runId
  const { request, response } = await askUser(
    { get: () => ({ bind: () => runtime }) }, { callId: runId },
    { kind: 'outline', payload: { markdown: state.outline.markdown } },
  )
  if (state.runId !== runId || state.task.status !== 'input_required' || !response) return
  const at = new Date().toISOString()
  if (outlineHandoff('outline', response.choice)) {
    await reportOutlinePause({ taskPauseProtocolVersion: 1 }, { callId: runId }, request)
    if (state.runId !== runId || state.task.status !== 'input_required') return
    const updateEvent = runtime.getSnapshot().events.at(-1)
    finishResult(request, { status: 'editing' })
    update({
      task: pauseTask(state.task, {
        reason: '等待你调整大纲', instruction: '请在原会话中修改大纲，发送消息后将继续制作。',
      }, { eventId: updateEvent?.eventId ?? runId, queuedMessageIds: [] }, at),
      conv: pauseConversation(state.conv, state.task.id, at),
    })
  } else {
    finishResult(request, { status: 'continued' })
    startRunning('')
  }
}
function syncQuestion() {
  if (currentRequestId) runtime.stop(currentRequestId, 'cancelled')
  currentRequestId = undefined
  if (state.task.status !== 'input_required') return
  void openQuestion().catch(error => console.error('Demo 大纲确认失败', error))
  currentRequestId = Object.keys(runtime.getSnapshot().requests).at(-1)
}
runtime.subscribe(notify)
syncQuestion()

window.addEventListener('storage', event => {
  if (event.key !== storageKey) return
  const next = read()
  if (!next) return
  const old = state
  state = next
  if (old.runId !== state.runId || old.task.status !== state.task.status) syncQuestion()
  notify()
})

function startRunning(reply: string) {
  const at = new Date().toISOString()
  const task = state.task.status === 'paused' ? resumeTask(state.task, at) : state.task
  update({
    reply, conv: activateConversation(state.conv, task.id, at),
    task: transitionTask({
      ...task, progressSteps: steps.map((step, index) => index === 2 ? { ...step, status: 'completed' }
        : index === 3 ? { ...step, status: 'in_progress' } : step),
    }, { status: 'running', header: '制作汇报', progressNote: reply ? '已收到补充说明，按当前大纲继续制作。' : '正在制作演示文稿。' }, at),
  })
}

const notesSeed = createConversation({ id: 'minutes', childSessionId: notesId, parentSessionId: leadId, title: '整理会议纪要' })
const notesTask = transitionTask(createTask({
  id: 'minutes-task', parentSessionId: leadId, conversationId: notesSeed.id, predecessorTaskId: null,
  subject: '整理会议纪要', prompt: '提取会议决议与负责人。',
}), { status: 'completed', result: '整理了 3 项待办。' })
const notesConv = settleConversation(notesSeed, notesTask)

function taskView({ pauseSource: _pauseSource, questionRequestId: _legacy, settlement: _settlement, ...task }: TaskRecord) {
  return { ...task, hasActiveSchedule: false }
}
function convView(conv: ConversationRecord) { return { ...conv, hasActiveSchedule: false } }

export const orchestrator = {
  async snapshot({ parentSessionId }: { parentSessionId: string }) {
    const request = currentRequestId && runtime.getSnapshot().requests[currentRequestId]
    const task = request && request.status === 'pending' && state.task.status === 'input_required'
      ? { ...state.task, pendingRequests: [{ requestId: request.requestId, title: request.card.title }] }
      : state.task
    const value = snapshotResultSchema.parse(parentSessionId === leadId ? {
      conversations: [convView(state.conv), convView(notesConv)],
      tasks: [taskView(task), taskView(notesTask)],
      schedules: [{
        id: 'quarterly-meeting', conversationId: state.conv.id, parentSessionId: leadId,
        conversationTitle: title, title: '季度经营汇报会', status: state.scheduleStatus, priority: 'P1',
        startAt: new Date(Date.parse(state.task.createdAt) + 3_600_000).toISOString(),
        createdAt: state.task.createdAt, updatedAt: state.task.updatedAt,
      }],
    } : { conversations: [], tasks: [], schedules: [] })
    return { ok: true as const, value }
  },
  async setScheduleStatus({ status }: { scheduleId: string; status: 'pending' | 'done' }) {
    update({ scheduleStatus: status })
    return { ok: true }
  },
}

export const demo = {
  getSnapshot: () => state,
  requestId: () => currentRequestId,
  subscribe(listener: () => void) {
    demoListeners.add(listener)
    return () => { demoListeners.delete(listener) }
  },
  restart() {
    update(fresh(true))
    syncQuestion()
    notify()
  },
  async saveOutline(value: string, expected: number, runId: string) {
    if (state.runId !== runId || state.outline.revision !== expected) throw new Error('大纲已更新，请刷新后重试')
    const outline = { ...state.outline, markdown: value, revision: expected + 1 }
    update({ outline })
    return outline
  },
  resume(reply: string) {
    if (state.task.status === 'paused') startRunning(reply)
  },
  complete() {
    if (state.task.status !== 'running') return
    const task = transitionTask({
      ...state.task,
      progressSteps: steps.map(step => ({ ...step, status: 'completed' })),
    }, { status: 'completed', result: '季度经营汇报已完成，共 8 页。' })
    update({ task, conv: settleConversation(state.conv, task) })
  },
}
