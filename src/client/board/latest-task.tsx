import { NAVI_NAME } from '../../identity.ts'
import React, { useEffect, useState } from 'react'
import type { ProgressStep, TaskRecord, TaskSnapshot } from '../../types.ts'
import { modelDisplayName } from '../../model-info.ts'
import type { BoardInteractionClient } from '../interaction.ts'
import { legacyQuestionCards } from '../legacy-questions.ts'

/** Material do_not_disturb_on：静默标识（与 DSH 应用内图标同源，内联避免依赖应用内部 alias）。 */
function SilentIcon(): React.ReactElement {
  return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm5 11H7v-2h10v2z" /></svg>
}

/** Material schedule：定时标识。 */
function ScheduleIcon(): React.ReactElement {
  return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z" /></svg>
}

export function TagChip(props: { kind: 'silent' | 'scheduled' | 'card'; title: string }): React.ReactElement {
  return <span className={`dsho-tag dsho-tag-${props.kind}`} title={props.title} aria-label={props.title}>
    {props.kind === 'silent' ? <SilentIcon /> : props.kind === 'scheduled' ? <ScheduleIcon /> : <CardIcon />}
  </span>
}

function CardIcon(): React.ReactElement {
  return <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3"><rect x="2.5" y="3.5" width="11" height="9" rx="2"/><path d="M5 6.5h6M5 9h4"/></svg>
}

/** 看板内的时间统一用短格式：10-29 09:31，避免整串年份挤占窄栏。 */
export function shortTime(value?: string): string {
  const t = Date.parse(value ?? '')
  if (Number.isNaN(t)) return value ?? '—'
  const d = new Date(t)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function durationText(task: TaskRecord, nowMs: number): string {
  const start = Date.parse(task.startedAt ?? task.createdAt)
  if (Number.isNaN(start)) return ''
  const stoppedAt = task.pause?.pausedAt ?? task.endedAt
  const end = stoppedAt ? Date.parse(stoppedAt) : nowMs
  if (Number.isNaN(end) || end < start) return ''
  const seconds = Math.floor(Math.max(0, end - start - (task.pausedMs ?? 0)) / 1000)
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (minutes > 0) return `耗时 ${minutes}m${String(rest).padStart(2, '0')}s`
  return `耗时 ${rest}s`
}

/** 模型来源脚注：路由发生时悬浮可分别查看传入与返回模型。 */
export function ModelCredit({ task }: { task: TaskRecord }): React.ReactElement | null {
  const model = modelDisplayName(task)
  if (!model) return null
  return <span
    className="dsho-modelCredit"
    title={`传入模型：${task.requestedModel}\n返回模型：${task.responseModel || '未返回'}`}
  >
    本次结果由「<span className="dsho-modelName">{model}</span>」提供
  </span>
}

export const taskStatusLabels: Record<string, string> = {
  queued: '排队中', running: '进行中', input_required: '待你操作', completed: '已完成',
  paused: '任务暂停', failed: '失败', interrupted: '已中断',
}

const blockReasonLabels: Record<string, string> = {
  permission_denied: '权限', configuration: '配置', dependency: '依赖',
  network: '网络', resource: '资源', runtime: '运行时',
}

export function ProgressSummary({ task }: { task: TaskSnapshot }) {
  const queued = task.status === 'queued'
  const summary = task.progressNote || task.progressSteps.find(step => step.status === 'in_progress')?.content
  const starting = !task.header && !summary && !task.progressSteps.length
  const title = task.header || (starting ? (queued ? '等待执行' : '任务已启动') : '最新进度')
  const note = starting ? (queued ? '正在等待任务启动…' : '正在等待首条进度…') : summary
  return <div className="dsho-progress" role="status" aria-atomic="true">
    <span className="dsho-progressTitle" title={title}>{title}</span>
    {note && <span key={note} className="dsho-progressNote" title={note}>{note}</span>}
  </div>
}

function StepList({ steps }: { steps: ProgressStep[] }): React.ReactElement | null {
  if (steps.length === 0) return null
  return <div className="dsho-stepList">
    <b>执行步骤<small>已完成 {steps.filter(step => step.status === 'completed').length} / {steps.length}</small></b>
    <ul className="dsho-steps">
      {steps.map((step, index) => <li key={`${index}-${step.content}`} className={`dsho-step-${step.status}`}>
        <span className="dsho-stepIcon" role="img" aria-label={
          step.status === 'completed' ? '已完成' : step.status === 'in_progress' ? '进行中' : '待执行'
        } />
        <span>{step.content}</span>
      </li>)}
    </ul>
  </div>
}

export function TaskTime({ task }: { task: TaskSnapshot }) {
  const [now, setNow] = useState(Date.now)
  const live = !task.pause && !task.endedAt && (task.status === 'running' || task.status === 'input_required')
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  const text = durationText(task, now)
  return text ? <span>{text}</span> : null
}

export function LatestTask({ task, file, display, interaction: { LegacyCardView } }: {
  task: TaskSnapshot
  file(path: string): React.ReactNode
  display(): void
  interaction: BoardInteractionClient
}) {
  const { delivery, progressNote, header, error, reasonCode, result } = task
  const live = task.status === 'running' || task.status === 'queued'
  const legacy = legacyQuestionCards(task.questions, task.answers).map((spec, i) => <LegacyCardView key={i} spec={spec} />)
  if (live) return <>
    <StepList steps={task.progressSteps} />
    {legacy}
  </>
  return <div className="dsho-detail">
    {task.status !== 'completed' && (header || progressNote) && <div role="status" aria-live="polite">
      <b>{header || '最新进度'}
        <time dateTime={task.updatedAt} title="任务更新时间">{shortTime(task.updatedAt).slice(-5)}</time>
      </b>
      {progressNote}
    </div>}
    {task.status !== 'completed' && <StepList steps={task.progressSteps ?? []} />}
    {task.status === 'interrupted' && <div>{task.cancelledReason || '任务已中断'}</div>}
    {error && <div className="dsho-error"><b>失败原因{reasonCode && ' · ' + blockReasonLabels[reasonCode]}</b>{error}</div>}
    {result && <div><b>结果</b>{result}</div>}
    {!!task.artifacts?.length && <div><b>制品</b>{task.artifacts.map(file)}</div>}
    {(task.uiRef || task.card) && <button className="dsho-display" type="button" onClick={display}>
      <TagChip kind="card" title="可视化" />打开可视化卡片 ↗
    </button>}
    {legacy}
    {delivery?.state === 'pending' && <small>{delivery.attempts ? '同步未成功，将自动重试' : `正在同步到${NAVI_NAME}…`}</small>}
    {delivery?.state === 'delivered' && <small>已同步到{NAVI_NAME} · {shortTime(delivery.deliveredAt)}</small>}
  </div>
}
