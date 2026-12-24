import React, { useMemo, useSyncExternalStore } from 'react'
import { LEAD_PRESET } from '../workers/catalog.ts'
import type { Navigation } from './navigation.ts'
import { shadowNative } from './native-slot.ts'

const owner = '@deepseek-ai/dsh-client-ui-agent-preset'

export function sidebarSessions<T extends { ids: readonly string[]; byId: Record<string, unknown> }>(
  list: T, bound?: string | null,
) {
  if (!bound || !list.byId[bound]) return list
  const byId = { ...list.byId }
  delete byId[bound]
  return { ...list, ids: list.ids.filter(id => id !== bound), byId }
}

function selectable(rows: { id: string }[]) {
  return rows.filter(row => row.id !== LEAD_PRESET)
}

export function installLeadSurfaces(slots: any, binding: Navigation['binding'],
  useSessionPreset: (props: any) => string | undefined) {
  const disposers = [
    // 仅改变原生工作区浏览器和搜索看到的列表，不改变导航、工作区归属或会话订阅。
    shadowNative(slots, 'sidebar.workspaces', '@deepseek-ai/dsh-client-ui-workspace', {}, ({ component: Native }) =>
      function Sidebar(props: any) {
        const id = useSyncExternalStore(binding.subscribe, binding.snapshot)
        const list = props.useSessions(state => state)
        const visible = useMemo(() => sidebarSessions(list, id), [list, id])
        return <Native {...props} useSessions={select => select(visible)} />
      }),
    shadowNative(slots, 'conversation.hero.agentPreset', owner, {}, ({ component: Native }) =>
      function Preset(props: any) {
        const state = props.useAgentPresetSeat(value => value)
        const visible = useMemo(() => ({ ...state, options: selectable(state.options) }), [state])
        if (state.current === LEAD_PRESET) return null
        return <Native {...props} useAgentPresetSeat={select => select(visible)} />
      }),
    shadowNative(slots, 'settings.section', owner, { id: 'agent-presets' }, ({ component: Native }) =>
      function Settings(props: any) {
        const state = props.useAgentPresetSection(value => value)
        const visible = useMemo(() => ({ ...state, rows: selectable(state.rows) }), [state])
        return <Native {...props} useAgentPresetSection={select => select(visible)} />
      }),
    shadowNative(slots, 'conversation.session.header.actions', owner, { id: 'agent-preset' }, ({ component: Native }) =>
      function Label(props: any) {
        return useSessionPreset(props) === LEAD_PRESET
          ? <span className="dsho-preset" data-lead><Native {...props} /></span> : <Native {...props} />
      }),
    shadowNative(slots, 'conversation.chat.node', '@deepseek-ai/dsh-client-ui-chat', { keys: ['turn-tail'] },
      ({ component: Native }) => function Footer(props: any) {
        const lead = useSessionPreset(props) === LEAD_PRESET
        function useAccess(action: string) {
          const allowed = props.useAccess(action)
          return allowed && !(lead && action === 'session/fork')
        }
        return <Native {...props} useAccess={useAccess} />
      }),
  ]
  return () => disposers.forEach(dispose => dispose())
}
