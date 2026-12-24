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

type Session = { projectionValues?: { agentPreset?: string } }
type Store<T> = { getSnapshot(): T; subscribe(listener: () => void): () => void }
interface Host {
  layout: { toggleSidebar(): void; selectPanel(id: null): void; panelInfo?: Store<{activePanelId: string | null}> }
  remote: { orchestrator: {
    leadBinding(input: {}): Promise<{ok: true; value: {sessionId: string | null}} | {ok: false}>
    openLead(input: {}): Promise<{ok:true; value:{sessionId:string}} | {ok:false; error?:{message?:string}}> } }
  sessions: { refresh(): Promise<unknown>; list: Store<{phase: string; byId: Record<string, Session>}> }
  workspaces: { list: Store<{phase: string; archivedSessionIds: string[]}> }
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

  let bound: string | null | undefined
  let restoring = true
  const listeners = new Set<() => void>()
  const cleanups: (() => void)[] = []
  const lifetime = new AbortController()
  function setBinding(id: string | null) {
    if (disposed || bound === id) return
    bound = id
    for (const listener of listeners) listener()
    restore()
  }
  const binding = {
    snapshot: () => bound,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
  }

  // 只在宿主实际恢复固定会话时打开看板，不替换普通会话和全页功能。
  function restore() {
    if (!restoring || disposed || bound === undefined || !selected()) return
    if (bound !== selected() || ctx.layout.panelInfo?.getSnapshot().activePanelId) {
      restoring = false
      return
    }
    if (!bound || !ready(bound) || ctx.sessions.list.getSnapshot().byId[bound]?.projectionValues?.agentPreset !== LEAD_PRESET) return
    // mounted 会先于 RC3 右栏实例完成赋值。等待本轮挂载结束，并复查当前会话。
    const id = bound
    queueMicrotask(() => {
      if (disposed || !restoring || !ready(id) || ctx.layout.panelInfo?.getSnapshot().activePanelId) return
      restoring = false
      show(id, 'board')
    })
  }

  let reading = false
  async function readBinding() {
    if (reading || disposed || bound) return
    reading = true
    try {
      const reply = await ctx.remote.orchestrator.leadBinding({})
      if (reply.ok && !bound) setBinding(reply.value.sessionId)
    } catch { /* 断线时保留当前视图，由重连事件重新读取。 */ }
    finally { reading = false }
  }

  function start() {
    cleanups.push(current.subscribe(restore), mounted.subscribe(restore), ctx.sessions.list.subscribe(restore))
    void readBinding()
  }

  function waitForLists() {
    const synced = () => ctx.workspaces.list.getSnapshot().phase === 'ready' && ctx.sessions.list.getSnapshot().phase === 'ready'
    if (synced()) return
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        stopSpaces()
        stopSessions()
        clearTimeout(timer)
        lifetime.signal.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve()
      }
      const abort = () => finish(Error('会话切换已取消'))
      const check = () => { if (synced()) finish() }
      const stopSpaces = ctx.workspaces.list.subscribe(check)
      const stopSessions = ctx.sessions.list.subscribe(check)
      const timer = setTimeout(() => finish(Error('会话同步超时，请重试')), 12000)
      lifetime.signal.addEventListener('abort', abort, { once: true })
      check()
    })
  }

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
    restoring = false
    const waiting = waitForLists()
    if (waiting) await waiting
    if (disposed) return
    const id = selected()
    const result = await ctx.remote.orchestrator.openLead({})
    if (result.ok === false) throw Error(result.error?.message || NAVI_OPEN_ERROR)
    const target = result.value.sessionId
    if (disposed) return
    setBinding(target)
    if (ctx.sessions.list.getSnapshot().byId[target]?.projectionValues?.agentPreset !== LEAD_PRESET) await ctx.sessions.refresh()
    if (disposed || (id && selected() !== id && selected() !== target)) return
    // 自动化任务等全页面板会卸载会话右栏，即使当前选中的就是司南也要先退出面板。
    ctx.layout.selectPanel(null)
    await navigate(target)
    if (disposed || !ready(target)) return
    if (typeof document !== 'undefined' && document.querySelector('.dsho-launcher[data-wide=true]:not([data-sidebar-collapsed] *)')) ctx.layout.toggleSidebar()
    show(target, 'board')
  }

  function show(sessionId: string, view: View) {
    if (!ready(sessionId)) throw Error('正在切换会话，请稍后重试')
    ctx.sidebarRight.openTab(view === 'board' ? BOARD_KIND : SCHEDULE_KIND, { params: { sessionId, view } })
  }

  return {
    ready, start, binding, readBinding,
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
    dispose() {
      disposed = true
      lifetime.abort()
      slide?.skipTransition()
      cancel?.()
      unsubscribe()
      for (const stop of cleanups) stop()
      listeners.clear()
      views.clear()
      origin = undefined
    },
  }
}
export type Navigation = ReturnType<typeof createNavigation>
