import React, { useState } from 'react'
import { shadowNative } from './native-slot.ts'
import { LEAD_PRESET } from '../workers/catalog.ts'
import { useBoard, type Feed } from './board/use-board.ts'
import type { Navigation } from './navigation.ts'
import { LeadAvatar } from './lead-mark.tsx'

type LeadFeed = Feed & { navigation: Navigation }
type Chat = {
  locations: { getTurn(turn: number): readonly string[] }
  nodes: { get(key: string): { kind: string; id?: string; data: { source?: { kind: string } } } | undefined }
}

// 头像随原生过程行挂载。只在同轮有过程行和唯一回投时移动来源。
const cache = new WeakMap<readonly string[], string | undefined>()
export function sourceForTurn(chat: Chat, turn: number) {
  const keys = chat.locations.getTurn(turn)
  if (cache.has(keys)) return cache.get(keys)
  let process = false
  const sources: string[] = []
  for (const key of keys) {
    const node = chat.nodes.get(key)
    if (node?.kind === 'turn-process') process = true
    if (node?.kind === 'turn-trigger' && node.data.source?.kind === 'orchestrator' && node.id) sources.push(node.id)
  }
  const source = process && sources.length === 1 ? sources[0] : undefined
  cache.set(keys, source)
  return source
}

function Citation({ feed, id, trigger, children }: {
  feed: LeadFeed; id: string; trigger: boolean; children: React.ReactNode
}) {
  const { data } = useBoard(feed)
  const conv = data?.sources.get(id)
  const [error, setError] = useState(false)
  if (!conv) return <>{children}</>
  if (trigger) return null
  if ('messageIds' in conv) return <span className="dsho-source dsho-archived"><span>{conv.title} · 已归档</span></span>
  return <>
    <button type="button" className="dsho-source" onClick={async () => {
      setError(false)
      try { await feed.navigation.enterChild(feed.sessionId, conv) } catch { setError(true) }
    }}>
      <svg viewBox="0 0 24 24" aria-hidden>
        <path d="M14 3H4a2 2 0 0 0-2 2v11l4-4h8a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm6 5a2 2 0 0 1 2 2v11l-4-4H9a2 2 0 0 1-2-2"/>
      </svg>
      <span>{conv.title}</span>
      <svg viewBox="0 0 24 24" aria-hidden><path d="m9 6 6 6-6 6"/></svg>
    </button>
    {error && <small role="alert">子会话暂时无法打开</small>}
  </>
}

export function installCitations(slots: any, feed: (id: string) => LeadFeed, usePreset: (props: any) => string | undefined) {
  const keys = ['turn-process', 'turn-trigger']
  return shadowNative(slots, 'conversation.chat.node', '@deepseek-ai/dsh-client-ui-chat', { keys }, entry => {
    if (entry.locale !== 'chat' || entry.inject) return
    const Native = entry.component
    const trigger = entry.options.key === 'turn-trigger'
    function LeadRow({ props, turn }: { props: any; turn: number }) {
      const source = props.useChat((chat: Chat) => sourceForTurn(chat, turn))
      const original = <Native {...props} />
      if (trigger && props.node.id !== source) return original
      const citation = source && <Citation feed={feed(props.sessionId)} id={source} trigger={trigger}>
        {trigger && original}
      </Citation>
      if (trigger) return citation || original
      return <div className="dsho-turn">
        <LeadAvatar />
        {original}
        {citation}
      </div>
    }
    return function ChatRow(props: any) {
      const lead = usePreset(props) === LEAD_PRESET
      const { node } = props
      const turn = trigger ? node.location?.turn?.turn : node.data.turn
      if (!lead || !props.useChat || turn == null || (trigger && node.data.source?.kind !== 'orchestrator')) return <Native {...props} />
      return <LeadRow props={props} turn={turn} />
    }
  })
}
