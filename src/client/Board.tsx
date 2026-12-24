import { NAVI_NAME } from '../identity.ts'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { OrchestratorClient } from '../remote.ts'
import type { ScheduleSnapshot } from '../types.ts'
import { questionClient, type BoardInteractionClient } from './interaction.ts'
import { ScheduleList } from './schedule-list.tsx'
import { SchedulePane } from './schedule-pane.tsx'
import { LatestTask, ProgressSummary, TagChip, ModelCredit, taskStatusLabels, shortTime, TaskTime } from './board/latest-task.tsx'
import { pausedTarget, timeline, type Question, type Conversation } from './board/projection.ts'
import { ArchiveButton, ArchiveDialog } from './board/archive.tsx'
import { ArtifactCard, type FileSource, type Resources } from './board/resources.tsx'
import { useBoard, type Feed } from './board/use-board.ts'
import type { BoardView, View } from './navigation.ts'

type BoardProps = Feed & {
  orchestrator: {
    [K in 'setScheduleStatus' | 'archiveConversation']: (request: Parameters<OrchestratorClient[K]>[0]) => Promise<{ ok: boolean; error?: { message?: string } }>
  }
  view: View
  visible?: boolean
  state: BoardView
  enterChild(conv: Conversation): Promise<void>
  resources: Resources
  interaction: BoardInteractionClient
}

const convStateLabels: Record<string, string> = { provisioning: '启动中', idle: '空闲' }
type Dialog = { id: number; question: Question; open: boolean }

function useToday() {
  const [date, setDate] = useState(() => new Date())
  useEffect(() => {
    const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
    const update = () => setDate(new Date())
    const timer = setTimeout(update, Math.max(0, +next - Date.now()))
    document.addEventListener('visibilitychange', update)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update) }
  }, [date])
  return date
}

export function Board(props: BoardProps) {
  const { state, orchestrator, interaction, resources, enterChild, view, visible = true } = props
  const { data, error, refresh } = useBoard(props)
  const today = useToday()
  const rows = useMemo(() => timeline(data?.rows ?? [], today), [data, today])
  const [archive, setArchive] = useState<Conversation>()
  const [questionDialog, setQuestionDialog] = useState<Dialog>()
  const questionDialogId = useRef(0)
  const [answered, setAnswered] = useState<Question>()
  const submission = useRef(0)
  const clearAnswer = useCallback(() => { submission.current++; setAnswered(undefined) }, [])
  const question = questionDialog?.question
  const client = useMemo(() => question && questionClient(interaction.client, question, () => {
    const id = ++submission.current
    return () => { if (id === submission.current) setAnswered(question) }
  }), [interaction.client, question])
  const [, redraw] = useState(0)
  const board = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = board.current
    if (!el || !data || !visible) return
    el.scrollTop = state.scroll[view]
    const anchor = view === 'board' && state.anchor
    if (anchor) {
      const section = [...el.querySelectorAll<HTMLElement>('[data-conversation]')].find(node => node.dataset.conversation === anchor.id)
      if (section) el.scrollTop += section.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset
    }
  }, [state, view, visible, !!data])

  function rememberPosition() {
    const el = board.current
    if (!el || !data || !el.clientHeight) return
    state.scroll[view] = el.scrollTop
    if (view !== 'board') return
    const top = el.getBoundingClientRect().top
    const first = [...el.querySelectorAll<HTMLElement>('[data-conversation]')].find(node => node.getBoundingClientRect().bottom > top)
    state.anchor = first ? { id: first.dataset.conversation!, offset: first.getBoundingClientRect().top - top } : undefined
  }

  useEffect(() => {
    if (!data) return
    setQuestionDialog(current => {
      if (!current?.open) return current
      const { sessionId, requestId } = current.question
      return data.rows.some(row => row.pending.some(q => q.sessionId === sessionId && q.requestId === requestId))
        ? current : { ...current, open: false }
    })
  }, [data])

  const [toast, setToast] = useState<string>()
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const showToast = useCallback((text: string) => {
    setToast(text)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(undefined), 2200)
  }, [])
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  async function openChild(conv: Conversation) {
    clearAnswer()
    try { await enterChild(conv) } catch (e) { showToast(e instanceof Error ? e.message : '子会话打开失败') }
  }

  // 提交回执和暂停快照可能乱序到达。离开看板、切到后台或超时后不再自动跳转。
  useEffect(() => {
    if (view !== 'board' || !visible) { clearAnswer(); return }
    document.addEventListener('visibilitychange', clearAnswer)
    const timer = answered && setTimeout(clearAnswer, 12000)
    return () => { document.removeEventListener('visibilitychange', clearAnswer); clearTimeout(timer) }
  }, [answered, view, visible, clearAnswer])

  useEffect(() => {
    if (!answered || !data || view !== 'board' || !visible || document.hidden) return
    const target = pausedTarget(data, answered)
    if (target) void openChild(target)
  }, [answered, data, view, visible])

  const file = (conv: FileSource | undefined, path: string, label?: string) =>
    <ArtifactCard key={path} path={path} label={label} run={async action => {
      if (!conv) return showToast('找不到来源子会话')
      try {
        const text = await resources.file(conv, path, action)
        if (text) showToast(text)
      } catch (err) { showToast(err instanceof Error ? err.message : '文件操作失败') }
    }} />
  const scheduleProps = {
    renderAttachment: (s: ScheduleSnapshot, path: string, label?: string) => file(data?.conversations.get(s.conversationId) ?? data?.archived.get(s.conversationId), path, label),
    showToast,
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
  const dialog = questionDialog && client && <CardDialog
    key={questionDialog.id}
    title="待你回答"
    open={questionDialog.open}
    onClose={() => setQuestionDialog(current => current?.id === questionDialog.id ? undefined : current)}
  >
    <RequestView client={client} sessionId={questionDialog.question.sessionId} requestId={questionDialog.question.requestId}
      showReceipt={false}
      onRequestChange={request => {
        if (request?.status === 'pending') return
        setQuestionDialog(current => current?.id === questionDialog.id && current.open ? { ...current, open: false } : current)
      }} />
  </CardDialog>

  return <div ref={board} className="dsho-board" onScroll={rememberPosition}>
    {dialog}
    {archive && <ArchiveDialog conv={archive} onClose={() => setArchive(undefined)}
      onConfirm={async () => {
        const result = await orchestrator.archiveConversation({
          parentSessionId: props.sessionId, conversationId: archive.id, revision: archive.revision,
        })
        if (!result.ok) throw new Error(result.error?.message || '归档失败，请重试')
        state.collapsed.delete(archive.id)
        setArchive(undefined)
        showToast('会话已归档')
        void refresh.current?.()
      }} />}
    {error && <p role="alert" className="dsho-error">{error} <button type="button" onClick={() => void refresh.current?.()}>重试</button></p>}
    {!error && !data && <p className="dsho-empty">正在加载…</p>}
    {data && view === 'sched' && <SchedulePane dates={state} schedules={data.schedules} onToggle={toggleSchedule} {...scheduleProps} />}
    {data && view === 'board' && !rows.length && <p className="dsho-empty">还没有子会话。向{NAVI_NAME}提出任务后，可以在这里查看进度。</p>}
    {view === 'board' && rows.map(({ conv, latest, pending, status, items, heading, count, period }) => {
      const active = status === 'running' || status === 'queued' || status === 'provisioning'
      const paused = status === 'paused'
      const attention = status === 'input_required'
      const summaryOnly = active && !latest?.progressSteps.length && !latest?.questions?.length
      const collapsed = summaryOnly || (state.collapsed.get(conv.id) ?? !(paused || attention))
      const toggle = () => { state.collapsed.set(conv.id, !collapsed); redraw(n => n + 1) }
      return <React.Fragment key={conv.id}>
        {heading && <h3 className="dsho-period">{heading} <span>{count}</span></h3>}
        <section data-conversation={conv.id} className={['dsho-conv', collapsed && 'dsho-conv-collapsed',
          active && 'dsho-conv-active', paused && 'dsho-conv-paused', attention && 'dsho-conv-attention'].filter(Boolean).join(' ')}>
          <header className="dsho-convHead">
            <button type="button" className="dsho-toggle" disabled={summaryOnly}
              aria-expanded={summaryOnly ? undefined : !collapsed} onClick={toggle}>
              {!summaryOnly && <span className="dsho-chevron" aria-hidden />}
              <span className="dsho-convTitle" title={conv.title}>{conv.title}</span>
              {latest?.silent && <TagChip kind="silent" title={`静默，任务结束时不通知${NAVI_NAME}`} />}
              {conv.hasActiveSchedule && <TagChip kind="scheduled" title="定时任务已启用" />}
              <span className={'dsho-badge dsho-badge-' + status}>{taskStatusLabels[status] ?? convStateLabels[status]}</span>
            </button>
            <button type="button" className="dsho-open" onClick={() => void openChild(conv)}>打开子会话</button>
            <ArchiveButton onClick={() => { clearAnswer(); setArchive(conv) }} />
          </header>
          {(pending.length > 0 || (active && latest)) && <div className="dsho-activity">
            {pending.length ? pending.map(question => <button key={question.requestId} type="button"
              className="dsho-askEntry" onClick={() => {
                clearAnswer()
                const id = ++questionDialogId.current
                setQuestionDialog(current => current ?? { id, question, open: true })
              }}>
              <span className="dsho-askIcon" aria-hidden>?</span>
              <span><b>待你回答</b><small title={question.title}>{question.title}</small></span>
              <span>打开</span>
            </button>) : latest && <ProgressSummary task={latest} />}
          </div>}
          {paused && <div className="dsho-pause">
            <b>{latest?.pause?.reason || '等待你处理'}</b>
            <p>{latest?.pause?.instruction || '在原会话中处理，发送消息后将继续。'}</p>
          </div>}
          {!!items.length && <ScheduleList schedules={items} onToggle={toggleSchedule} {...scheduleProps} />}
          {!collapsed && (latest ? <LatestTask key={latest.id} task={latest} status={status} interaction={interaction}
            file={path => file(conv, path)} display={() => {
              try { resources.display(conv, latest) } catch { showToast('卡片暂时无法打开，请在子会话中查看') }
            }} /> : <p className="dsho-empty">尚无任务详情 <button type="button" onClick={() => void refresh.current?.()}>刷新</button></p>)}
          <footer className="dsho-taskFoot">
            {period && <span>{period}</span>}
            {latest ? <>
              <div className="dsho-times">
                <span>最新任务</span>
                <time dateTime={latest.createdAt}>创建 {shortTime(latest.createdAt)}</time>
                <time dateTime={latest.updatedAt} title={shortTime(latest.updatedAt)}>更新 {shortTime(latest.updatedAt).slice(-5)}</time>
                {latest.status === 'running' && latest.lastResumedAt
                  ? <time dateTime={latest.lastResumedAt} title={shortTime(latest.lastResumedAt)}>已恢复</time>
                  : <TaskTime task={latest} />}
              </div>
              <ModelCredit task={latest} />
            </> : <time dateTime={conv.updatedAt}>更新 {shortTime(conv.updatedAt)}</time>}
          </footer>
        </section>
      </React.Fragment>
    })}
    {toast && <div className="dsho-toast" role="status">{toast}</div>}
  </div>
}
