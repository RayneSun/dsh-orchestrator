import React, { useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import remoteContribution from '../remote.ts'
import { Board } from './Board.tsx'
import type { BoardInteractionClient } from './interaction.ts'
import { registerSettingsCard } from './settings-card.tsx'
import { LEAD_PRESET } from '../workers/catalog.ts'
import { BOARD_KIND, revealTaskBoard, watchTaskBoard } from './task-attention.ts'
import { registerMemoryToolRow } from './memory-tool-row.tsx'

const PLUGIN_ID = '@cmjt/dsh-orchestrator'
const TAB_ID = `${PLUGIN_ID}/board`
export const inject = ['remote', 'slots', 'uiWorkspace', 'sidebarRightTabs', 'sidebarRight', 'configForms', 'dshInteractionClient']

function useSessionPreset({ sessionId, useSessions }: {
  sessionId: string
  useSessions(select: (state: { byId: Record<string, { projectionValues?: { agentPreset?: unknown } }> }) => string | undefined): string | undefined
}): string | undefined {
  return useSessions(state => {
    const preset = state.byId[sessionId]?.projectionValues?.agentPreset
    return typeof preset === 'string' ? preset : undefined
  })
}

function HeaderButton(props: any): React.ReactElement | null {
  const sessionId = String(props.sessionId ?? '')
  const isLead = useSessionPreset(props) === LEAD_PRESET
  const [activatedSession, setActivatedSession] = useState<string>()
  useEffect(() => {
    if (!isLead || !sessionId) return
    return watchTaskBoard({
      sessionId,
      orchestrator: props.orchestrator,
      remoteEvents: props.remoteEvents,
      sidebarRight: props.sidebarRight,
      onActivation: activated => setActivatedSession(activated ? sessionId : undefined),
      onDispatch: () => revealTaskBoard(props.sidebarRight, sessionId),
    })
  }, [isLead, sessionId, props.orchestrator, props.remoteEvents, props.sidebarRight])

  if (!isLead || activatedSession !== sessionId) return null
  return <button
    className="dsho-headerButton"
    type="button"
    onClick={() => revealTaskBoard(props.sidebarRight, sessionId)}
  >任务看板</button>
}

function BoardBody(props: any): React.ReactElement | null {
  if (useSessionPreset(props) !== LEAD_PRESET) return null
  return <Board
    sessionId={props.sessionId}
    useTabInfo={props.useTabInfo}
    orchestrator={props.orchestrator}
    remoteEvents={props.remoteEvents}
    uiWorkspace={props.uiWorkspace}
    interaction={props.interaction}
  />
}

function BoardTitle(props: any): React.ReactElement | null {
  const preset = useSessionPreset(props)
  const close = props.useTabInfo().tab.actions.close
  useEffect(() => {
    if (preset && preset !== LEAD_PRESET) close()
  }, [preset, close])
  return preset === LEAD_PRESET ? <>任务看板</> : null
}

function registerUi(ctx: any): void {
  // $mount 创建的是独立服务键 remote.orchestrator；必须在这个 inject fiber 内取出。
  const orchestrator = ctx.remote.orchestrator
  const interaction = ctx.get('dshInteractionClient') as BoardInteractionClient
  if (!interaction?.RequestView || !interaction.CardDialog || !interaction.DisplayView || !interaction.LegacyCardView) {
    throw new Error('任务看板需要同一 profile 中已启用的 @cmjt/dsh-interaction-core ^0.3.0')
  }
  registerMemoryToolRow(ctx)
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: TAB_ID,
    kind: BOARD_KIND,
    priority: 'extension',
    title: () => '任务看板',
  }))

  ctx.effect(() => {
    const disposeHeader = ctx.slots.inject(
      'conversation.session.header.utilities',
      () => ctx.slots.register({
        name: 'conversation.session.header.utilities',
        id: `${PLUGIN_ID}/header`,
        order: -6,
        inject: (sessionId: string) => ({
          sessionId,
          sidebarRight: ctx.sidebarRight,
          orchestrator,
          remoteEvents: ctx.remote,
        }),
      }, HeaderButton),
    )
    const disposeBody = ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab',
      key: TAB_ID,
      inject: (sessionId: string) => ({
        sessionId,
        orchestrator,
        remoteEvents: ctx.remote,
        uiWorkspace: ctx.uiWorkspace,
        interaction,
      }),
    }, BoardBody))
    const disposeTitle = ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab.title',
      key: TAB_ID,
      inject: () => ({}),
    }, BoardTitle))
    return async () => {
      for (const dispose of [disposeTitle, disposeBody, disposeHeader]) await Promise.resolve(dispose())
    }
  })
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
    ['remote.orchestrator', 'remote', 'remote.session', 'slots', 'uiWorkspace', 'sidebarRightTabs', 'sidebarRight', 'dshInteractionClient'],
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
