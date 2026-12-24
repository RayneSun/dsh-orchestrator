import { createInteractionRuntime } from '@demo-core/src/interaction/runtime.ts'
import type { DisplaySnapshot } from '@demo-core/src/interaction/contract.ts'
import { createDemoRequestClient } from '@demo-core/docs/demo/shared-request.ts'
import {
  askUser, DECISION_RENDERER, finishResult, outlineHandoff, parseDecisionAnswer, reportOutlinePause,
} from '@demo-ppt/lib/interaction.mjs'
import {
  activateConversation, awaitingConversation, interruptTaskForRevision, pauseConversation, pauseTask,
  resumeTask, settleConversation, transitionTask,
} from '../../src/state-machine.ts'
import { taskPausedEvent, taskPauseInput } from '../../src/interaction.ts'
import type { ArchiveConversationRequest } from '../../src/remote.ts'
import { createConversation, createTask, snapshotResultSchema, type ConversationRecord, type TaskRecord } from '../../src/types.ts'

export const leadId = 'demo-main'
export const childId = 'demo-quarterly-report'
export const notesId = 'demo-minutes'
const scheduleId = 'quarterly-meeting'
const storageKey = 'orchestrator-board-demo'
const title = '季度经营汇报'
const markdown = '# 季度经营分析\n\n## 第 1 页　经营概况\n\n- 收入、利润及目标完成率\n\n## 第 2 页　业务增长\n\n- 对比各业务线的增长情况\n\n## 第 3 页　下一季度计划\n\n- 重点项目和资源安排'
const steps = [
  { content: '整理经营数据', status: 'completed' as const },
  { content: '生成汇报大纲', status: 'completed' as const },
  { content: '确认汇报大纲', status: 'in_progress' as const },
  { content: '制作演示文稿', status: 'pending' as const },
]

type DemoScenario = 'outline' | 'progress'

function fresh(scenario: DemoScenario) {
  const at = new Date().toISOString()
  const seed = createConversation({
    id: 'quarterly', childSessionId: childId, parentSessionId: leadId, title,
    workspaceName: 'quarterly-report', workspaceDir: '/demo/quarterly-report',
  })
  const initial = createTask({
    id: 'quarterly-task', conversationId: seed.id, parentSessionId: leadId, predecessorTaskId: null,
    subject: title, prompt: '根据经营数据做一套 8 页汇报 PPT，先确认大纲。',
  })
  const running = transitionTask(scenario === 'progress' ? {
    ...initial, requestedModel: 'DeepSeek',
  } : {
    ...initial, startedAt: new Date(Date.now() - 120_000).toISOString(), progressSteps: steps,
  }, { status: 'running' }, at)
  const active = activateConversation(seed, running.id, at)
  const task = scenario === 'progress' ? running
    : transitionTask(running, { status: 'input_required', pendingRequests: [] }, at)
  return {
    archived: [] as string[],
    runId: crypto.randomUUID(),
    task,
    conv: scenario === 'outline' ? awaitingConversation(active, at) : active,
    outline: { file: 'outline.md', project: 'quarterly-report', markdown, revision: 1 },
    reply: '',
    scheduleStatus: 'pending' as 'pending' | 'done',
  }
}

type DemoState = ReturnType<typeof fresh>
const demoListeners = new Set<() => void>()
const notify = () => { for (const listener of demoListeners) listener() }
function applyArchive(value: DemoState): DemoState {
  if (!value.archived.includes(value.conv.id)) return value
  const task = interruptTaskForRevision(value.task, '子会话已归档')
  return task === value.task ? value : { ...value, task, conv: settleConversation(value.conv, task) }
}
function read(): DemoState | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (saved) return applyArchive({ archived: [], ...saved })
  }
  catch { return undefined }
}
let state = read() ?? fresh('progress')
function update(patch: Partial<DemoState>) {
  state = { ...state, ...patch }
  try { localStorage.setItem(storageKey, JSON.stringify(state)) } catch { /* The current tab can still run the demo. */ }
  notify()
}

const runtime = createInteractionRuntime({
  executionId: 'orchestrator-demo',
  statuses: { [`${taskPausedEvent}@1`]: payload => taskPauseInput.safeParse(payload).error?.message },
  customAnswers: {
    [DECISION_RENDERER]: (answer, data) => {
      try { parseDecisionAnswer(data, answer); return undefined }
      catch (error) { return (error as Error).message }
    },
  },
})
const resultDisplay = {
  uiRef: 'ui_b1fbd981-87a0-4a56-88ab-6b7d0678efcc',
  placement: 'reference',
  card: {
    type: 'display', title: '经营汇报结果', initialView: 'expanded',
    expanded: { blocks: [{ type: 'genui', spec: { items: [
      { type: 'stat', label: '完成页数', value: '8 页' },
      { type: 'stat', label: '核对项', value: '3 项' },
    ] } }] },
  },
} satisfies DisplaySnapshot
export function resolveDisplay(uiRef: string) {
  return uiRef === resultDisplay.uiRef ? resultDisplay : undefined
}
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
      }, { eventId: updateEvent?.eventId ?? runId, queuedMessageIds: [], requestId: request.id }, at),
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

function taskView({ pauseSource, questionRequestId: _legacy, settlement: _settlement, ...task }: TaskRecord) {
  return { ...task, pauseRequestId: pauseSource?.requestId, hasActiveSchedule: false }
}
function convView(conv: ConversationRecord) { return { ...conv, hasActiveSchedule: false } }

export const orchestrator = {
  async snapshot({ parentSessionId }: { parentSessionId: string }) {
    const request = currentRequestId ? runtime.getSnapshot().requests[currentRequestId] : undefined
    let task = state.task
    if (request?.status === 'pending' && task.status === 'input_required') {
      task = { ...task, pendingRequests: [{ requestId: request.requestId, title: request.card.title }] }
    } else if (task.status === 'completed') {
      task = { ...task, artifacts: [state.outline.file], uiRef: resultDisplay.uiRef }
    }
    const archived = new Set(state.archived)
    const value = snapshotResultSchema.parse(parentSessionId === leadId ? {
      conversations: [convView(state.conv), convView(notesConv)].filter(conv => !archived.has(conv.id)),
      tasks: [taskView(task), taskView(notesTask)].filter(item => !archived.has(item.conversationId)),
      archivedSources: archived.has(state.conv.id) ? [{
        id: state.conv.id, title, parentSessionId: leadId, childSessionId: state.conv.childSessionId,
        workspaceDir: state.conv.workspaceDir, messageIds: [],
      }] : [],
      schedules: [{
        id: scheduleId, conversationId: state.conv.id, parentSessionId: leadId,
        conversationTitle: title, title: '季度经营汇报会', status: state.scheduleStatus, priority: 'P1',
        startAt: state.task.createdAt,
        attachments: state.task.status === 'completed' ? [{ path: state.outline.file, name: '汇报大纲' }] : [],
        createdAt: state.task.createdAt, updatedAt: state.task.updatedAt,
      }],
    } : { conversations: [], tasks: [], schedules: [] })
    return { ok: true as const, value }
  },
  async archiveConversation({ parentSessionId, conversationId, revision }: ArchiveConversationRequest) {
    if (parentSessionId !== leadId) return { ok: false, error: { message: '无法访问该子会话' } }
    if (state.archived.includes(conversationId)) return { ok: true }
    const conv = [state.conv, notesConv].find(item => item.id === conversationId)
    if (!conv || conv.revision !== revision) return { ok: false, error: { message: '子会话已变化，请重新确认' } }
    update(applyArchive({ ...state, archived: [...state.archived, conversationId] }))
    if (conversationId === state.conv.id) syncQuestion()
    return { ok: true }
  },
  async setScheduleStatus({ scheduleId: id, status }: { scheduleId: string; status: 'pending' | 'done' }) {
    if (id !== scheduleId) return { ok: false, error: { message: '找不到示例日程' } }
    update({ scheduleStatus: status })
    return { ok: true }
  },
}

export const demo = {
  hasSession(id: string) {
    const conv = [state.conv, notesConv].find(item => item.childSessionId === id)
    return !!conv && !state.archived.includes(conv.id)
  },
  getSnapshot: () => state,
  requestId: () => currentRequestId,
  subscribe(listener: () => void) {
    demoListeners.add(listener)
    return () => { demoListeners.delete(listener) }
  },
  restart(scenario: DemoScenario) {
    update(fresh(scenario))
    syncQuestion()
    notify()
  },
  advanceProgress() {
    const { task } = state
    if (!canAdvanceProgress(task)) return
    const first = !task.progressSteps.length
    const activeStep = first ? 1 : 2
    const progressSteps = steps.map((step, index) => ({
      content: step.content,
      status: index < activeStep ? 'completed' as const : index === activeStep ? 'in_progress' as const : 'pending' as const,
    }))
    const progressNote = first ? '已整理经营数据，正在生成汇报大纲。' : '汇报大纲已生成，正在核对页数和内容。'
    update({
      task: transitionTask({ ...task, progressSteps }, { status: 'running', header: '准备汇报', progressNote }),
    })
  },
  async saveOutline(value: string, expected: number, runId: string) {
    if (state.task.status !== 'paused' || state.runId !== runId || state.outline.revision !== expected) {
      throw new Error('大纲已更新或编辑已结束，请刷新后重试')
    }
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

export function canAdvanceProgress(task: TaskRecord) {
  return task.status === 'running' &&
    (!task.progressSteps.length || task.progressSteps[1]?.status === 'in_progress')
}
