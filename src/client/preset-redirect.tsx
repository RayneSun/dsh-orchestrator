import React from 'react'
import { NAVI_OPEN_ERROR } from '../identity.ts'
import { LEAD_PRESET } from '../workers/catalog.ts'
import { shadowNative } from './native-slot.ts'
import type { Navigation } from './navigation.ts'

const owner = '@deepseek-ai/dsh-client-ui-agent-preset'

function PresetSeat({ useAgentPresetSeat, children }: {
  useAgentPresetSeat(select: (state: { current?: string }) => boolean): boolean
  children: React.ReactNode
}) {
  const lead = useAgentPresetSeat(state => state.current === LEAD_PRESET)
  return <span className="dsho-preset" data-lead={lead}>{children}</span>
}

// 保留原生选择器、注入的 store 和普通预设动作。只按预设 ID 标识主控。
export function installPresetRedirect(slots: any, navigation: Pick<Navigation, 'openLead'>,
  useSessionPreset: (props: any) => string | undefined) {
  const seats = [
    ['conversation.hero.agentPreset', undefined, 'select'],
    ['conversation.input.left', 'agent-preset', 'select'],
    ['settings.section', 'agent-presets', 'makeDefault'],
  ] as const
  const disposers = seats.map(([name, id, action]) =>
    shadowNative(slots, name, owner, { id }, ({component: Native}) =>
      function Preset(props: any) {
        async function select(preset: string) {
          if (preset !== LEAD_PRESET) return props[action](preset)
          try { await navigation.openLead() } catch (error) {
            return error instanceof Error ? error.message : NAVI_OPEN_ERROR
          }
        }
        const native = <Native {...props} {...{ [action]: select }} />
        return action === 'select' && props.useAgentPresetSeat
          ? <PresetSeat useAgentPresetSeat={props.useAgentPresetSeat}>{native}</PresetSeat>
          : native
      }))
  disposers.push(shadowNative(slots, 'conversation.session.header.actions', owner, { id: 'agent-preset' },
    ({ component: Native }) => function PresetLabel(props: any) {
      const lead = useSessionPreset(props) === LEAD_PRESET
      return lead ? <span className="dsho-preset" data-lead><Native {...props} /></span> : <Native {...props} />
    }))
  return () => disposers.forEach(dispose => dispose())
}
