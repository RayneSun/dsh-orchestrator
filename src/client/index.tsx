import React, { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { RequestView } from '@cmjt/dsh-interaction-core'
import { NAVI_NAME, NAVI_OPEN_ERROR } from '../identity.ts'
import remoteContribution from '../remote.ts'
import { Board } from './Board.tsx'
import type { BoardInteractionClient } from './interaction.ts'
import { registerSettingsCard } from './settings-card.tsx'
import { LEAD_PRESET } from '../workers/catalog.ts'
import { BOARD_KIND, watchTaskBoard } from './task-attention.ts'
import { registerMemoryToolRow } from './memory-tool-row.tsx'
import { SCHEDULE_KIND, createNavigation, type Navigation } from './navigation.ts'
import { PresentedDownload, createResources, DISPLAY_KIND } from './board/resources.tsx'
import { useBoard } from './board/use-board.ts'
import { LeadMark } from './lead-mark.tsx'
import { installLeadSurfaces } from './lead-surfaces.tsx'
import { installCitations } from './delivery-source.tsx'

const PLUGIN_ID = '@cmjt/dsh-orchestrator'
const TAB_ID = `${PLUGIN_ID}/board`
export const inject = ['remote', 'slots', 'uiWorkspace', 'sidebarRightTabs', 'sidebarRight', 'configForms', 'dshInteractionClient']

type SessionList = { byId: Record<string, { projectionValues?: { agentPreset?: unknown } }> }
type SnapshotStore<T> = { subscribe(listener: () => void): () => void; getSnapshot(): T }

function useSessionPreset({ sessionId, useSessions }: {
  sessionId: string
  useSessions(select: (state: SessionList) => string | undefined): string | undefined
}): string | undefined {
  return useSessions(state => {
    const preset = state.byId[sessionId]?.projectionValues?.agentPreset
    return typeof preset === 'string' ? preset : undefined
  })
}

function Launcher({ children, wide, navigation }: {children: React.ReactNode; wide: boolean; navigation: Navigation}) {
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  return <div className="dsho-launcher" data-wide={wide}>
    {children}
    <button type="button" aria-label={NAVI_NAME} aria-busy={opening} disabled={opening} title={error || NAVI_NAME} onClick={async () => {
      setError('')
      setOpening(true)
      try { await navigation.openLead() } catch (e) { setError(e instanceof Error ? e.message : NAVI_OPEN_ERROR) }
      finally { setOpening(false) }
    }}>
      <LeadMark />
      {wide && (opening ? '正在打开…' : NAVI_NAME)}
    </button>
    {error && <small role="alert">{error}</small>}
  </div>
}

function HeaderButton(props: any) {
  const { sessionId, sidebarRight, orchestrator, remoteEvents } = props
  const navigation: Navigation = props.navigation
  const isLead = useSessionPreset(props) === LEAD_PRESET
  const state = navigation.view(isLead ? sessionId : '')
  const visible = useSyncExternalStore(state.subscribe, state.snapshot)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!isLead) return
    return watchTaskBoard({
      sessionId, orchestrator, remoteEvents, sidebarRight,
      canReveal: () => !state.visited && navigation.ready(sessionId) && !document.hidden,
      onUpdate: () => state.update({ unread: true }),
    })
  }, [isLead, state, sessionId, navigation, sidebarRight, orchestrator, remoteEvents])

  if (!isLead) return null
  const run = async (action: () => void | Promise<void>) => {
    setError('')
    try { await action() } catch (e) { setError(e instanceof Error ? e.message : '操作失败，请重试') }
  }
  return <span className="dsho-controls">
    {(['board', 'sched'] as const).map(target => <button key={target} className="dsho-headerButton"
      type="button" aria-pressed={visible[target]} onClick={() => void run(() => navigation.show(sessionId, target))}>
      {target === 'board' ? '子会话' : '日程'}
      {target === 'board' && visible.unread && <i aria-label="有新进展" />}
    </button>)}
    {error && <small role="alert">{error}</small>}
  </span>
}

function HeaderLeading({ current, sessions, navigation }: {
  current: SnapshotStore<{ key?: string }>; sessions: SnapshotStore<SessionList>; navigation: Navigation
}) {
  const { key } = useSyncExternalStore(current.subscribe, current.getSnapshot)
  const isLead = useSyncExternalStore(sessions.subscribe,
    () => key !== undefined && sessions.getSnapshot().byId[key]?.projectionValues?.agentPreset === LEAD_PRESET)
  if (isLead) return <span className="dsho-leadTitle">{NAVI_NAME}</span>
  return key && navigation.mode(key) ? <ReturnButton key={key} navigation={navigation} /> : null
}

function ReturnButton({ navigation }: { navigation: Navigation }) {
  const [error, setError] = useState('')
  return <span className="dsho-controls">
    <button type="button" className="dsho-return" onClick={async () => {
      try { await navigation.returnToLead() } catch { setError(`暂时无法返回${NAVI_NAME}`) }
    }}><span aria-hidden>←</span> 返回{NAVI_NAME}</button>
    <span aria-hidden>›</span>
    {error && <small role="alert">{error}</small>}
  </span>
}

function BoardBody(props: any) {
  const { sessionId, navigation, kind } = props
  const { tab } = props.useTabInfo()
  const isLead = useSessionPreset(props) === LEAD_PRESET
  const state = (navigation as Navigation).view(sessionId)
  const view = kind === BOARD_KIND ? 'board' : 'sched'
  useLayoutEffect(() => {
    if (!isLead || !tab.visible || !navigation.ready(sessionId)) return
    state.visited = true
    state.update({ [view]: true })
    return () => state.update({ [view]: false })
  }, [isLead, state, sessionId, navigation, tab.visible, view])
  if (!isLead) return null
  return <Board key={sessionId} {...props} state={state} view={view} visible={tab.visible} enterChild={conv => navigation.enterChild(sessionId, conv)} />
}

function DisplayBody(props: any) {
  const { tab } = props.useTabInfo()
  const { data, error } = useBoard(props)
  const target = tab.navigation.params
  const conv = data?.conversations.get(target?.conversationId)
  const task = data?.tasks.get(target?.taskId)
  const { DisplayView, LegacyCardView } = props.interaction as BoardInteractionClient
  if (!target || target.lead !== props.sessionId || !conv || !task || task.conversationId !== conv.id ||
      (task.uiRef ?? 'legacy') !== target.ref || (!task.uiRef && !task.card)) {
    return <p className="dsho-empty">{error || (!data ? '正在加载…' : '展示已失效，请从看板重新打开')}</p>
  }
  return <div className="dsho-board">{task.uiRef
    ? <DisplayView sessionId={conv.childSessionId} uiRef={task.uiRef} />
    : <LegacyCardView spec={task.card} />}</div>
}

function BoardTitle(props: any) {
  const preset = useSessionPreset(props)
  const close = props.useTabInfo().tab.actions.close
  useEffect(() => {
    if (preset && preset !== LEAD_PRESET) close()
  }, [preset, close])
  return preset === LEAD_PRESET ? <>{props.title}</> : null
}

function registerUi(ctx: any): void {
  const orchestrator = ctx.remote.orchestrator
  const client = ctx.get('dshInteractionClient')
  if (!RequestView || !client?.CardDialog || !client.DisplayView || !client.LegacyCardView) {
    throw new Error('任务看板需要同一 profile 中已启用的 @cmjt/dsh-interaction-core ^0.3.0')
  }
  const interaction: BoardInteractionClient = { client, RequestView, CardDialog: client.CardDialog,
    DisplayView: client.DisplayView, LegacyCardView: client.LegacyCardView }
  const navigation = createNavigation(ctx)
  ctx.provide('orchestratorNavigation', { mode: navigation.mode })
  ctx.effect(() => {
    navigation.start()
    const off = ctx.remote.$on('commands/change', navigation.readBinding)
    const reset = ctx.on('connection/reset', navigation.readBinding)
    return () => { off(); reset(); navigation.dispose() }
  })
  registerMemoryToolRow(ctx)
  const common = (sessionId: string) => ({ sessionId, orchestrator, remoteEvents: ctx.remote, navigation, sidebarRight: ctx.sidebarRight })
  const slot = (name: string, options: object, component: React.ComponentType<any>) =>
    ctx.effect(() => ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, component)))
  ctx.effect(() => installLeadSurfaces(ctx.slots, navigation.binding, useSessionPreset))
  slot('deliverables.file.actions', { id: PLUGIN_ID + '/download' }, props =>
    useSessionPreset(props) === LEAD_PRESET ? <PresentedDownload {...props} ctx={ctx} /> : null)
  slot('conversation.header.leading', { id: PLUGIN_ID + '/leading', priority: 1 },
    () => <HeaderLeading current={ctx.uiSession.adapter.current} sessions={ctx.sessions.list} navigation={navigation} />)
  slot('sidebar.session.action', { id: PLUGIN_ID + '/launcher' }, props => <Launcher {...props} navigation={navigation} />)
  slot('conversation.session.header.utilities', { id: PLUGIN_ID + '/header', order: -6, inject: common }, HeaderButton)
  // DSH 空白会话隐藏整行标题工具，改走同一会话的原生欢迎页操作区。
  slot('conversation.hero.options', { id: PLUGIN_ID + '/welcome', inject: common }, HeaderButton)
  for (const [id, kind, title, Body] of [
    [TAB_ID, BOARD_KIND, '子会话', BoardBody],
    [PLUGIN_ID + '/schedule', SCHEDULE_KIND, '日程', BoardBody],
    [PLUGIN_ID + '/display', DISPLAY_KIND, '可视化', DisplayBody],
  ] as const) {
    ctx.effect(() => ctx.sidebarRightTabs.register({ id, kind, priority: 'extension', title: () => title }))
    slot('sidebar.right.pane.tab', {
      key: id,
      inject: (sessionId: string) => ({ ...common(sessionId), kind, interaction, resources: createResources(ctx, navigation, sessionId) }),
    }, Body)
    slot('sidebar.right.pane.tab.title', { key: id, inject: () => ({ title }) }, BoardTitle)
  }
  ctx.effect(() => installCitations(ctx.slots, common, useSessionPreset))
}

export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const client = ctx as any
  let disposeRemote: () => Promise<void>
  try {
    disposeRemote = await client.remote.$mount(remoteContribution)
  } catch (error) {
    console.error('orchestrator remote mount failed', error)
    throw error
  }

  let settings: { dispose(): Promise<void> } | undefined
  // 设置卡片在自己的注入作用域读取模型与编排接口。
  try {
    settings = client.inject(['remote.models', 'remote.orchestrator'], registerSettingsCard)
    await settings
  } catch (error) {
    console.error('orchestrator settings card mount failed', error)
    await settings?.dispose()
    settings = undefined
  }

  const ui = client.inject(
    ['remote.orchestrator', 'remote', 'remote.session', 'sessions', 'workspaces', 'layout', 'uiSession', 'remote.workspaceFiles', 'fileActions', 'slots', 'uiWorkspace', 'sidebarRightTabs', 'sidebarRight', 'dshInteractionClient'],
    registerUi,
  )
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    await settings?.dispose()
    await disposeRemote()
    throw error
  }

  return async () => {
    await ui.dispose()
    await settings?.dispose()
    await disposeRemote()
  }
}
