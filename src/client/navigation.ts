import { NAVI_OPEN_ERROR } from '../identity.ts'
import { LEAD_PRESET } from '../workers/catalog.ts'
import type { Conversation } from './board/projection.ts'
import { BOARD_KIND } from './task-attention.ts'

export const SCHEDULE_KIND = 'orchestratorSchedule'
export type View = 'board' | 'sched'

export function createBoardView() {
  const listeners = new Set<() => void>()
  let state = { board: false, sched: false, unread: false }
  return {
    collapsed: new Map<string, boolean>(),
    date: undefined as string | undefined,
    anchor: undefined as { id: string; offset: number } | undefined,
    scroll: { board: 0, sched: 0 },
    visited: false,
    snapshot: () => state,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    update(patch: Partial<typeof state>) {
      const next = { ...state, ...patch }
      if (next.board) next.unread = false
      if (next.board === state.board && next.sched === state.sched && next.unread === state.unread) return
      state = next
      for (const fn of listeners) fn()
    },
  }
}
export type BoardView = ReturnType<typeof createBoardView>

type Session = { updatedAt: number; projectionValues?: { agentPreset?: string } }
type Workspace = { workspaceId: string; sessionIds: string[]; createdAt: string }
type Store<T> = { getSnapshot(): T; subscribe(listener: () => void): () => void }
interface Host {
  layout: { toggleSidebar(): void; selectPanel(id: null): void }
  remote: { orchestrator: { openLead(input: {workspaceId?: string}): Promise<{ok:true; value:{sessionId:string}} | {ok:false; error?:{message?:string}}> } }
  sessions: { refresh(): Promise<unknown>; list: Store<{phase: string; byId: Record<string, Session>}> }
  workspaces: { list: Store<{phase: string; items: Workspace[]; archivedSessionIds: string[]}> }
  uiWorkspace: {
    openSession(id: string): void
  }
  uiSession: { adapter: { current: Store<{key?: string}> } }
  sidebarRight: {
    mounted: Store<string | undefined>
    openTab(kind: string, options: {params: {sessionId: string; view: View}}): void
  }
}

export function createNavigation(ctx: Host) {
  const current = ctx.uiSession.adapter.current
  const mounted = ctx.sidebarRight.mounted
  const selected = () => current.getSnapshot().key
  const ready = (id: string) => !!id && selected() === id && mounted.getSnapshot() === id
  const views = new Map<string, BoardView>()
  let origin: { lead: string; child: string; paused: boolean } | undefined
  let pending: Promise<void> | undefined
  let cancel: (() => void) | undefined
  let slide: ViewTransition | undefined
  let disposed = false

  const unsubscribe = current.subscribe(() => {
    if (origin && selected() !== origin.child && !cancel) origin = undefined
  })

  // 仅接管和返回使用快照。主控连同看板留在底层，原生左栏始终可见。
  async function switchView(direction: 'enter' | 'back', open: () => Promise<void>) {
    const previous = selected()
    if (typeof document === 'undefined' || !document.startViewTransition || document.hidden ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return open()
    const panel = document.querySelector('[data-phase]:has([data-conversation-header-leading])')
    if (!panel) return open()
    const transition = document.startViewTransition(async () => {
      if (disposed || transition !== slide || selected() !== previous) return
      // 慢连接继续走原生加载，避免等待会话超时期间冻结整个页面。
      const timer = setTimeout(() => transition.skipTransition(), 250)
      try { await open() } finally { clearTimeout(timer) }
    })
    slide = transition
    const root = document.documentElement
    root.style.setProperty('--dsho-rail', `${panel.getBoundingClientRect().left}px`)
    root.dataset.dshoSlide = direction
    transition.ready.catch(() => {}) // 切换被跳过时 ready 会拒绝，导航结果由 finished 传递。
    try { await transition.finished } finally {
      if (slide === transition) {
        slide = undefined
        delete root.dataset.dshoSlide
        root.style.removeProperty('--dsho-rail')
      }
    }
  }

  function navigate(id: string, from?: typeof origin) {
    cancel?.()
    const previous = selected()
    if (ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(id)) throw Error('会话已归档')
    return new Promise<void>((resolve, reject) => {
      const saved = origin
      if (from) origin = from
      const finish = (error?: Error) => {
        offCurrent()
        offMounted()
        clearTimeout(timer)
        cancel = undefined
        if (error) {
          origin = selected() === saved?.child ? saved : undefined
          reject(error)
        } else {
          origin = from
          resolve()
        }
      }
      const check = () => {
        if (ready(id)) finish()
        else if (selected() && selected() !== previous && selected() !== id) cancel?.()
      }
      const offCurrent = current.subscribe(check)
      const offMounted = mounted.subscribe(check)
      const timer = setTimeout(() => finish(Error('会话打开超时，请重试')), 12000)
      cancel = () => finish(Error('会话切换已取消'))
      try {
        if (selected() !== id) ctx.uiWorkspace.openSession(id)
        if (cancel) check()
      } catch (error) { finish(error as Error) }
    })
  }

  async function openLead() {
    const id = selected()
    const spaces = ctx.workspaces.list.getSnapshot()
    const sessions = ctx.sessions.list.getSnapshot()
    if (spaces.phase !== 'ready' || sessions.phase !== 'ready') throw Error('会话同步中，请稍后再试')
    const { byId } = sessions
    const active = spaces.items.find(w => id && w.sessionIds.includes(id))
    const recent = (w: Workspace) => w.sessionIds.reduce((t, key) => Math.max(t, byId[key]?.updatedAt ?? 0), 0) || Date.parse(w.createdAt)
    const workspace = active ?? [...spaces.items].sort((a, b) => recent(b) - recent(a))[0]
    const result = await ctx.remote.orchestrator.openLead({ workspaceId: workspace?.workspaceId })
    if (result.ok === false) throw Error(result.error?.message || NAVI_OPEN_ERROR)
    const target = result.value.sessionId
    if (byId[target]?.projectionValues?.agentPreset !== LEAD_PRESET) await ctx.sessions.refresh()
    if (disposed || (selected() !== id && selected() !== target)) return
    await navigate(target)
    if (disposed || !ready(target)) return
    ctx.layout.selectPanel(null)
    if (typeof document !== 'undefined' && document.querySelector('.dsho-launcher[data-wide=true]:not([data-sidebar-collapsed] *)')) ctx.layout.toggleSidebar()
    show(target, 'board')
  }

  function show(sessionId: string, view: View) {
    if (!ready(sessionId)) throw Error('正在切换会话，请稍后重试')
    ctx.sidebarRight.openTab(view === 'board' ? BOARD_KIND : SCHEDULE_KIND, { params: { sessionId, view } })
  }

  return {
    ready,
    mode(id: string) { return origin?.child === id ? (origin.paused ? 'paused' : 'conversation') : undefined },
    enterChild(lead: string, conv: Conversation) {
      if (!ready(lead) || conv.parentSessionId !== lead || !conv.childSessionId || conv.childSessionId === lead) {
        throw Error('当前会话已切换，请刷新后重试')
      }
      const child = conv.childSessionId
      return switchView('enter', () => navigate(child, { lead, child, paused: conv.state === 'paused' }))
    },
    openLead() { return pending ??= openLead().finally(() => { pending = undefined }) },
    view(id: string) {
      if (!views.has(id)) views.set(id, createBoardView())
      return views.get(id)!
    },
    show,
    async returnToLead() {
      if (!origin || selected() !== origin.child) return
      const { lead } = origin
      await switchView('back', () => navigate(lead))
    },
    dispose() { disposed = true; slide?.skipTransition(); cancel?.(); unsubscribe(); views.clear(); origin = undefined },
  }
}
export type Navigation = ReturnType<typeof createNavigation>
