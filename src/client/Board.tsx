import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { OrchestratorClient, SnapshotRequest } from '../remote.ts'
import type { BoardInteractionClient } from './interaction.ts'
import { ScheduleList } from './schedule-list.tsx'
import { TaskBox, TagChip, ModelCredit, taskStatusLabels, shortTime, durationText } from './task-box.tsx'
import { SchedulePane } from './schedule-pane.tsx'
import { sortSchedules } from './schedule-ordering.ts'
import { activeTaskStatuses } from '../types.ts'
import { BOARD_REVEAL_EVENT, isDispatchedTask, subscribeBoardSnapshot } from './task-attention.ts'

import type { ConversationRecord, ScheduleSnapshot, Snapshot, TaskSnapshot } from '../types.ts'

interface BoardProps {
  sessionId?: string
  useTabInfo?: () => { tab: { navigation?: { params?: unknown }; actions?: { close(): void } } }
  orchestrator: {
    snapshot(request: SnapshotRequest): Promise<{ ok: true; value: Snapshot } | { ok: false; error?: { message?: string } }>
    setScheduleStatus(request: Parameters<OrchestratorClient['setScheduleStatus']>[0]): Promise<{ ok: boolean; error?: { message?: string } }>
  }
  remoteEvents: {
    $on(event: string, listener: () => void): () => void
    session?: {
      openWorkspacePath?(request: { path: string; action?: 'reveal' }): Promise<{ ok: boolean; error?: { message?: string } }>
    }
  }
  uiWorkspace: any
  interaction: BoardInteractionClient
}

const convStateLabels: Record<string, string> = {
  provisioning: '启动中', running: '进行中', idle: '空闲', input_required: '待你操作', paused: '任务暂停', failed: '失败',
}

type BoardQuestion = { sessionId: string; requestId: string; title: string }
type BoardQuestionDialog = { id: number; question: BoardQuestion; open: boolean }

function questionKey({ sessionId, requestId }: BoardQuestion): string {
  return JSON.stringify([sessionId, requestId])
}

export function Board({ sessionId: propSessionId, useTabInfo, ...props }: BoardProps): React.ReactElement {
  const tab = useTabInfo?.().tab
  const params = tab?.navigation?.params as { sessionId?: unknown } | undefined
  const sessionId = propSessionId ?? (typeof params?.sessionId === 'string' ? params.sessionId : undefined)
  return <SessionBoard key={sessionId} sessionId={sessionId} closeTab={tab?.actions?.close} {...props} />
}

function SessionBoard({ sessionId, closeTab, orchestrator, remoteEvents, uiWorkspace, interaction }: Omit<BoardProps, 'useTabInfo'> & {
  closeTab?: () => void
}): React.ReactElement | null {
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>()
  const refresh = useRef<() => Promise<void>>(undefined)
  // 用户手动折叠/展开覆盖默认行为；默认活动子会话展开、结束的折叠。
  const [collapsedOverride, setCollapsedOverride] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string>()
  // 进行中任务的耗时每秒实时刷新。
  const [nowMs, setNowMs] = useState(() => Date.now())
  // 看板/日程双页签：切回看板即清除未读提醒点（lastSeen 记录最近查看时间）。
  const [tab, setTab] = useState<'board' | 'sched'>('board')
  const [questionDialog, setQuestionDialog] = useState<BoardQuestionDialog>()
  const questionDialogId = useRef(0)
  const lastSeenAt = useRef(Date.now())
  const inactive = snapshot !== undefined && !snapshot.tasks.some(isDispatchedTask)

  useEffect(() => {
    if (inactive) closeTab?.()
  }, [inactive, closeTab])

  useEffect(() => {
    const reveal = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== sessionId) return
      lastSeenAt.current = Date.now()
      setTab('board')
    }
    window.addEventListener(BOARD_REVEAL_EVENT, reveal)
    return () => window.removeEventListener(BOARD_REVEAL_EVENT, reveal)
  }, [sessionId])

  useEffect(() => {
    if (!sessionId) return
    setSnapshot(undefined)
    setError(undefined)
    const feed = subscribeBoardSnapshot(orchestrator, remoteEvents, sessionId, result => {
      if (result.ok) setSnapshot(result.value)
      setError(result.ok === true ? undefined : result.error?.message ?? '读取任务看板失败')
    })
    refresh.current = feed.refresh
    const ticker = setInterval(() => setNowMs(Date.now()), 1000)
    return () => {
      refresh.current = undefined
      clearInterval(ticker)
      feed.dispose()
    }
  }, [sessionId, orchestrator, remoteEvents])

  const tasksByConversation = useMemo(() => {
    const map = new Map<string, TaskSnapshot[]>()
    for (const task of snapshot?.tasks ?? []) {
      map.set(task.conversationId, [...(map.get(task.conversationId) ?? []), task])
    }
    return map
  }, [snapshot])

  const questionsByConversation = useMemo(() => {
    return new Map((snapshot?.conversations ?? []).map(conv => [conv.id, (tasksByConversation.get(conv.id) ?? [])
      .flatMap(task => task.pendingRequests ?? [])
      .map(request => ({ ...request, sessionId: conv.childSessionId }))]))
  }, [snapshot, tasksByConversation])

  useEffect(() => {
    if (!snapshot) return
    setQuestionDialog(current => {
      if (!current?.open) return current
      const { sessionId, requestId } = current.question
      for (const questions of questionsByConversation.values()) {
        if (questions.some(question => question.sessionId === sessionId && question.requestId === requestId)) return current
      }
      return { ...current, open: false }
    })
  }, [questionsByConversation, snapshot])

  const schedulesByConversation = useMemo(() => {
    const map = new Map<string, ScheduleSnapshot[]>()
    for (const schedule of snapshot?.schedules ?? []) {
      map.set(schedule.conversationId, [...(map.get(schedule.conversationId) ?? []), schedule])
    }
    // 由近及远：会话内日程按 startAt 升序，无时间沉底
    for (const [key, list] of map) map.set(key, sortSchedules(list))
    return map
  }, [snapshot])

  // 制品点击反馈：成功/失败都给 toast，打开失败自动降级为在文件管理器中显示。
  const [toast, setToast] = useState<string>()
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const showToast = useCallback((text: string) => {
    setToast(text)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(undefined), 2200)
  }, [])
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  const openArtifact = useCallback(async (conv: ConversationRecord, artifact: string) => {
    // 注意：remoteEvents.session 的 getter 本身就可能抛错（cordis inject 可见性），
    // 必须把整个函数体包进 try，否则点击静默无反馈。
    try {
      const opener = remoteEvents.session?.openWorkspacePath
      if (!opener) { showToast('当前环境不支持打开文件'); return }
      if (!conv.workspaceDir) { showToast('缺少工作区路径，无法打开'); return }
      const path = `${conv.workspaceDir.replace(/\/+$/, '')}/${artifact}`
      const opened = await opener({ path })
      if (opened?.ok) { showToast(`已打开：${artifact}`); return }
      const revealed = await opener({ path, action: 'reveal' })
      showToast(revealed?.ok ? `已在文件管理器中显示：${artifact}` : `打开失败：${opened?.error?.message ?? revealed?.error?.message ?? '未知错误'}`)
    } catch (err) {
      showToast(`打开失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [remoteEvents, showToast])

  const openChildSession = async (childSessionId: string) => {
    try {
      await uiWorkspace.openSession(childSessionId)
    } catch (err) {
      showToast(`打开子会话失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // 用户画勾/取消日程：走 RPC 持久化后立刻刷新看板（用户/Worker 双向同步同一张表）。
  const toggleSchedule = useCallback(async (schedule: ScheduleSnapshot) => {
    try {
      const result = await orchestrator.setScheduleStatus({ scheduleId: schedule.id, status: schedule.status === 'done' ? 'pending' : 'done' })
      if (!result.ok) throw new Error(result.error?.message ?? '未能保存日程')
      void refresh.current?.()
    } catch (err) {
      showToast(`更新日程失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [orchestrator, showToast])

  const { CardDialog, RequestView } = interaction
  const dialog = questionDialog && <CardDialog
    key={questionDialog.id}
    title="待你回答"
    open={questionDialog.open}
    onClose={() => setQuestionDialog(current => current?.id === questionDialog.id ? undefined : current)}
  >
    <RequestView sessionId={questionDialog.question.sessionId} requestId={questionDialog.question.requestId}
      showReceipt={false}
      onRequestChange={request => {
        if (request?.status === 'pending') return
        setQuestionDialog(current => current?.id === questionDialog.id && current.open ? { ...current, open: false } : current)
      }} />
  </CardDialog>

  if (inactive && closeTab) return null
  const header = <>
    <p className="dsho-demo-notice" role="note">本页面是demo 看板，仅用于展示能提供的字段。<strong>不建议作为最终的交互页面！</strong></p>
    <h2 className="dsho-title">任务看板{!error && snapshot?.conversations.length ? ` · ${snapshot.conversations.length} 个子会话` : ''}</h2>
  </>
  if (!sessionId || error || !snapshot) {
    return <div className="dsho-board">
      {header}
      {dialog}
      {error
        ? <p className="dsho-empty dsho-error" role="alert">{error}</p>
        : <p className="dsho-empty">{sessionId ? '正在加载任务看板…' : '无法确定主会话 ID。'}</p>}
    </div>
  }
  if (snapshot.conversations.length === 0) {
    return <div className="dsho-board">
      {header}
      {dialog}
      <div className="dsho-empty">还没有子会话。向主控助理提出需要执行的任务后，这里会显示每个子会话的状态和任务进度。</div>
    </div>
  }

  const isSilentConversation = (convId: string): boolean => {
    const convTasks = tasksByConversation.get(convId) ?? []
    return convTasks[convTasks.length - 1]?.silent === true
  }

  // 未读提醒点：停留在日程页时，若有任务晚于最近一次看板查看时间更新则亮起（颜色跟最新任务状态）。
  const latestTask = [...snapshot.tasks].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]
  const hasUnseen = tab === 'sched' && Boolean(latestTask && Date.parse(latestTask.updatedAt) > lastSeenAt.current)
  const latestStatus = latestTask?.status
  const notifKind = latestStatus === 'failed' || latestStatus === 'input_required' || latestStatus === 'paused' ? latestStatus : 'running'
  const switchTab = (next: 'board' | 'sched'): void => {
    setTab(next)
    if (next === 'board') lastSeenAt.current = Date.now()
  }

  return <div className="dsho-board">
    {header}
    {dialog}
    <div className="dsho-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === 'board'} className={`dsho-tab${tab === 'board' ? ' on' : ''}`} onClick={() => switchTab('board')}>
        {hasUnseen && <span className={`dsho-notif dsho-notif-${notifKind}`} />}
        会话
      </button>
      <button type="button" role="tab" aria-selected={tab === 'sched'} className={`dsho-tab${tab === 'sched' ? ' on' : ''}`} onClick={() => switchTab('sched')}>日程</button>
    </div>
    {toast && <div className="dsho-toast" role="status">{toast}</div>}
    {tab === 'sched' && <SchedulePane
      schedules={snapshot.schedules}
      onToggle={toggleSchedule}
      onOpenAttachment={(schedule, path) => {
        const conv = snapshot.conversations.find(item => item.id === schedule.conversationId)
        if (conv) void openArtifact(conv, path)
        else showToast('找不到来源子会话，无法打开附件')
      }}
      showToast={showToast}
    />}
    {tab === 'board' && snapshot.conversations.map(conv => {
      const tasks = tasksByConversation.get(conv.id) ?? []
      const latest = tasks[tasks.length - 1]
      const silentConv = isSilentConversation(conv.id)
      const active = conv.state === 'running' || conv.state === 'provisioning' || conv.state === 'input_required'
        || tasks.some(task => (activeTaskStatuses as readonly string[]).includes(task.status))
      // 会话头徽标跟随最新一轮任务；无任务时回退会话状态。
      const headState = latest ? latest.status : conv.state
      const paused = latest?.status === 'paused'
      const collapsed = collapsedOverride[conv.id] ?? !(active || paused)
      const toggle = (): void => setCollapsedOverride(prev => ({ ...prev, [conv.id]: !collapsed }))
      const questions = questionsByConversation.get(conv.id) ?? []
      const awaitingInput = questions.length > 0
      const convSchedules = schedulesByConversation.get(conv.id) ?? []
      return <section
        className={`dsho-conv${active && !awaitingInput && !paused ? ' dsho-conv-active' : ''}${collapsed ? ' dsho-conv-collapsed' : ''}${awaitingInput ? ' dsho-conv-attention' : ''}${paused ? ' dsho-conv-paused' : ''}`}
        key={conv.id}
      >
        <header
          className="dsho-convHead"
          role="button"
          tabIndex={0}
          aria-expanded={!collapsed}
          onClick={toggle}
          onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggle() } }}
        >
          <span className="dsho-chevron" aria-hidden />
          {silentConv && <TagChip kind="silent" title="静默工作流：终态不会通知主会话" />}
          {conv.hasActiveSchedule && <TagChip kind="scheduled" title="本会话有活动定时任务，到点在子会话触发" />}
          <span className="dsho-convTitle" title={conv.title}>{conv.title}</span>
          <span className={`dsho-badge dsho-badge-${headState}`}>{taskStatusLabels[headState] ?? convStateLabels[headState] ?? headState}</span>
          {!paused && <button className="dsho-open" type="button" onClick={event => {
            event.stopPropagation()
            void openChildSession(conv.childSessionId)
          }}>打开子会话</button>}
        </header>
        {paused && <div className="dsho-pause">
          <b>{latest.pause?.reason || '等待你处理'}</b>
          <p>{latest.pause?.instruction || '在原会话中处理，发送消息后将继续。'}</p>
          <button type="button" onClick={() => void openChildSession(conv.childSessionId)}>
            打开子会话 <span aria-hidden>↗</span>
          </button>
        </div>}
        {latest?.status === 'running' && latest.lastResumedAt && <p className="dsho-resumed">
          已从历史会话恢复 <time dateTime={latest.lastResumedAt}>{shortTime(latest.lastResumedAt)}</time>
        </p>}
        {/* 折叠态也恒显：问题卡 + 用户待办（会话头之下、任务区之外） */}
        {questions.map(question => <button key={questionKey(question)} type="button"
          className="dsho-ask dsho-askEntry" onClick={() => {
            const id = ++questionDialogId.current
            setQuestionDialog(current => current ?? { id, question, open: true })
          }}>
          <span className="dsho-askIcon" aria-hidden>?</span>
          <span><b>待你回答</b><small title={question.title}>{question.title}</small></span>
          <span>打开</span>
        </button>)}
        {convSchedules.length > 0 && <ScheduleList schedules={convSchedules} onToggle={toggleSchedule} showToast={showToast} onOpenAttachment={(_schedule, path) => void openArtifact(conv, path)} />}
        {collapsed && latest && <div className="dsho-collapsedTime">
          <span>最新任务 · 创建 {shortTime(latest.createdAt)}{(() => { const d = durationText(latest, nowMs); return d ? ` · ${d}` : '' })()}</span>
          <ModelCredit task={latest} />
        </div>}
        <div className="dsho-body"><div>
          <div className="dsho-bodyInner">
            {conv.workspaceName && <div className="dsho-meta">工作区：{conv.workspaceName}</div>}
            <TaskBox conv={conv} tasks={tasks} nowMs={nowMs} onOpenArtifact={openArtifact} interaction={interaction} />
          </div>
        </div></div>
      </section>
    })}
  </div>
}
