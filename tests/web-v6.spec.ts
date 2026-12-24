import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Board } from '../src/client/Board.tsx'
import { LatestTask, ProgressSummary } from '../src/client/board/latest-task.tsx'
import { describe, expect, it, vi } from 'vitest'
import { createConversation, createTask, snapshotResultSchema } from '../src/types.ts'
import { indexSnapshot, pausedTarget, timeline } from '../src/client/board/projection.ts'
import { questionClient } from '../src/client/interaction.ts'
import { createBoardView, createNavigation } from '../src/client/navigation.ts'
import { ArtifactCard, createResources, PresentedDownload } from '../src/client/board/resources.tsx'
import { installCitations, sourceForTurn } from '../src/client/delivery-source.tsx'
import * as board from '../src/client/board/use-board.ts'
import { installLeadSurfaces, sidebarSessions } from '../src/client/lead-surfaces.tsx'
import { LEAD_PRESET } from '../src/workers/catalog.ts'

const lead = 'lead'
const child = 'child'
const updatedAt = '2026-12-23T12:00:00'
const conv = { ...createConversation({ id: 'c', childSessionId: child, parentSessionId: lead, title: '经营汇报' }),
  state: 'idle' as const, lastTaskId: 't', hasActiveSchedule: false }
const task = { ...createTask({ id: 't', parentSessionId: lead, conversationId: 'c', predecessorTaskId: null, subject: '经营汇报', prompt: '核对' }),
  updatedAt, status: 'completed' as const, hasActiveSchedule: false }
const delivery = { state: 'delivered', messageId: 'notice', deliveredAt: updatedAt }
const snapshot = (tasks: unknown[], conversations: unknown[] = [conv], schedules: unknown[] = []) =>
  snapshotResultSchema.parse({ conversations, tasks, schedules })

describe('主控 Web 会话投影', () => {
  it('制品按真实路径使用原生文件图标，显示名不参与类型判断', () => {
    const path = '交付/USB 协议介绍.PPTX'
    const html = renderToStaticMarkup(createElement(ArtifactCard, { path, label: '汇报文件', run: vi.fn() }))
    expect(html).toContain(`data-file-type-path="${path}" width="20" height="20"`)
    expect(html).toContain('<strong>汇报文件</strong><small>PPTX</small>')
  })

  const question = { taskId: task.id, sessionId: child, requestId: 'q', title: '确认' }

  it('只有本窗口首次提交成功可等待暂停，不改变共享 Core 客户端', async () => {
    const submit = vi.fn().mockResolvedValueOnce({ status: 'invalid' }).mockResolvedValueOnce({ status: 'already-answered' })
      .mockResolvedValue({ status: 'answered' })
    const accepted = vi.fn()
    const client = questionClient({ submit } as any, question, () => accepted)
    const answer = { choice: 'adjust' }
    await client.submit(child, 'q', 1, answer)
    await client.submit(child, 'q', 1, answer)
    await client.submit(child, 'other', 1, answer)
    expect(accepted).not.toHaveBeenCalled()
    await client.submit(child, 'q', 1, answer)
    expect(accepted).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledTimes(4)
    expect(submit).toHaveBeenLastCalledWith(child, 'q', 1, answer)
  })

  it('仅在原子会话的活动任务因本次请求暂停时进入，旧暂停和改单不跳转', () => {
    const paused = { ...conv, state: 'paused', activeTaskId: task.id }
    const view = (requestId?: string, conversation = paused) => indexSnapshot(snapshot([
      { ...task, status: 'paused', pauseRequestId: requestId },
    ], [conversation]), lead)
    expect(pausedTarget(view('q'), question)?.childSessionId).toBe(child)
    expect(pausedTarget(view(), question)).toBeUndefined()
    expect(pausedTarget(view('other'), question)).toBeUndefined()
    expect(pausedTarget(view('q', { ...paused, activeTaskId: 'new' }), question)).toBeUndefined()
    expect(pausedTarget(view('q'), { ...question, sessionId: 'other' })).toBeUndefined()
  })

  it('待答属于当前任务，重复请求和历史待答不串入，历史来源仍可点击', () => {
    const pendingRequests = [{ requestId: 'q', title: '确认' }]
    const data = snapshot([{ ...task, delivery, pendingRequests: [...pendingRequests, { requestId: 'stale', title: '过期待答' }] },
      { ...task, id: 'new', status: 'running', pendingRequests: [...pendingRequests, ...pendingRequests] },
      { ...task, id: 'old', updatedAt: '2030-01-01' }, { ...task, id: 'foreign', parentSessionId: 'other', delivery }],
    [{ ...conv, activeTaskId: 'new' }])
    const result = indexSnapshot(data, lead)
    expect(indexSnapshot(data, lead)).toBe(result)
    expect(result.rows[0]).toMatchObject({ latest: { id: 'new' }, status: 'input_required' })
    expect(result.rows[0].pending).toEqual([{ sessionId: child, taskId: 'new', ...pendingRequests[0] }])
    expect(result.sources.get('notice')?.childSessionId).toBe(child)
    expect(indexSnapshot(data, 'unrelated').rows).toHaveLength(0)
  })

  it('不猜测无效任务指针，不选重复消息，不提前认领待投递', () => {
    const data = snapshot([{ ...task, conversationId: 'another' }, { ...task, id: 'a', delivery },
      { ...task, id: 'b', delivery }, { ...task, id: 'd', delivery: { state: 'pending' } }])
    const result = indexSnapshot(data, lead)
    expect(result.rows[0].latest).toBeUndefined()
    expect([...result.sources.values()]).toEqual([null])
  })

  it('同状态下有待办优先，时间回跳用行内周期，已完成日程不提权', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    const statuses = ['completed', 'completed', 'running', 'failed', 'paused', 'input_required']
    const data = snapshot(ids.map((id, i) => ({ ...task, id, conversationId: id, status: statuses[i],
      updatedAt: i === 1 ? '2026-12-13T23:59:59' : i === 2 ? '2026-12-14T00:00:00' : updatedAt })),
    ids.map(id => ({ ...conv, id, lastTaskId: id })), ['a','b'].map(id => ({
      id, parentSessionId: lead, conversationId: id, conversationTitle: id, title: id, status: id === 'a' ? 'done' : 'pending',
      createdAt: updatedAt, updatedAt,
    })))
    const rows = timeline(indexSnapshot(data, lead).rows, new Date(updatedAt))
    expect(rows.map(row => row.conv.id)).toEqual(['f', 'e', 'd', 'c', 'b', 'a'])
    expect(rows[0]).toMatchObject({heading: '优先处理', count: 3})
    expect(rows.slice(3).map(row => row.period)).toEqual(['上周', '更早', '本周'])
    expect(timeline(rows.slice(4).reverse(), new Date(updatedAt)).map(r => r.heading)).toEqual(['本周', '更早'])
  })
})

function store<T>(initial: T) {
  const listeners = new Set<() => void>()
  return { getSnapshot: () => initial, subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    set(next: T) { initial = next; for (const listener of listeners) listener() }, listeners }
}

function host() {
  const current = store({key: lead})
  const mounted = store(lead)
  const byId = Object.fromEntries([lead, child].map((id, i) => [id, {id, updatedAt: i, projectionValues: {agentPreset: i ? 'worker' : LEAD_PRESET}}]))
  const ctx = {
    uiSession: {adapter: {current}}, layout: {toggleSidebar:vi.fn(),selectPanel:vi.fn()}, sessions: {refresh:vi.fn(), list: store({phase: 'ready', byId})},
    workspaces: {list: store({phase:'ready', items:[{workspaceId:'w', sessionIds:[lead,child], createdAt:updatedAt}], archivedSessionIds:[] as string[]})},
    uiWorkspace: { openSession: vi.fn(), startSession: vi.fn(), connectWorkspace: vi.fn(async () => lead) },
    sidebarRight: {mounted, openTab: vi.fn(), openResource: vi.fn(), openContent: vi.fn()},
    remote: { orchestrator: {leadBinding:vi.fn(async () => ({ok:true as const,value:{sessionId:lead}})),openLead:vi.fn(async () => ({ok:true as const,value:{sessionId:lead}}))}, workspaceFiles: {stat: vi.fn(async () => ({ok:true,value:{absolutePath:'/work/汇报 1.md'}}))} },
  }
  return {ctx, navigation: createNavigation(ctx), current, mounted}
}

describe('主控接管和原生资源', () => {
  it('仅接管往返播放相反方向的动画，切换失败时也清除页面标记', async () => {
    const { ctx, navigation, current, mounted } = host()
    const root = { dataset: { dshoSlide: undefined as string | undefined }, style: { setProperty: vi.fn(), removeProperty: vi.fn() } }
    const directions: string[] = []
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
    vi.stubGlobal('document', {
      documentElement: root,
      querySelector: () => ({ getBoundingClientRect: () => ({ left: 56 }) }),
      startViewTransition(update: () => Promise<void>) {
        return { ready: Promise.resolve(), finished: Promise.resolve().then(update) }
      },
    })
    ctx.uiWorkspace.openSession.mockImplementation((key: string) => {
      directions.push(root.dataset.dshoSlide!)
      current.set({ key })
      mounted.set(key)
    })
    try {
      await navigation.enterChild(lead, conv)
      expect(root.dataset.dshoSlide).toBeUndefined()
      await navigation.returnToLead()
      expect(directions).toEqual(['enter', 'back'])
      expect(root.style.setProperty).toHaveBeenCalledWith('--dsho-rail', '56px')
      ctx.workspaces.list.getSnapshot().archivedSessionIds.push(child)
      await expect(navigation.enterChild(lead, conv)).rejects.toThrow('归档')
      expect(root.dataset.dshoSlide).toBeUndefined()
      expect(root.style.removeProperty).toHaveBeenCalledTimes(3)
    } finally {
      navigation.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('两个原生标签可独立显示和关闭，日程不会清除看板未读点', () => {
    const { navigation } = host()
    const state = navigation.view(lead)
    state.update({ sched:true, unread:true })
    expect(state.snapshot()).toEqual({ sched:true, board:false, unread:true })
    state.update({ board:true })
    state.update({ sched:false })
    expect(state.snapshot()).toEqual({ sched:false, board:true, unread:false })
    navigation.dispose()
  })

  it('先公开普通接管意图，再等待会话与侧栏都就绪。手动重入无返回来源', async () => {
    const {ctx, navigation, current, mounted} = host()
    const entering = navigation.enterChild(lead, conv)
    expect(navigation.mode(child)).toBe('conversation')
    current.set({key:child})
    expect(navigation.ready(child)).toBe(false)
    mounted.set(child)
    await entering
    const back = navigation.returnToLead()
    expect(ctx.uiWorkspace.openSession).toHaveBeenLastCalledWith(lead)
    current.set({key:lead})
    mounted.set(lead)
    await back
    current.set({key:child})
    expect(navigation.mode(child)).toBeUndefined()
    navigation.dispose()
    expect(current.listeners.size + mounted.listeners.size).toBe(0)
  })

  it('暂停接管使用同一个会话入口，让业务插件处理面板，不重复提交答复', async () => {
    const {ctx, navigation, current, mounted} = host()
    const entering = navigation.enterChild(lead, { ...conv, state: 'paused' })
    expect(navigation.mode(child)).toBe('paused')
    current.set({key:child})
    mounted.set(child)
    await entering
    expect(ctx.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith(child)
    expect(ctx.sidebarRight.openTab).not.toHaveBeenCalled()
    navigation.dispose()
  })

  it.each([lead, child])('从全页面板返回司南，先关闭面板再等右栏挂载（原会话 %s）', async selected => {
    const { ctx, navigation, current, mounted } = host()
    current.set({ key: selected })
    mounted.set(undefined)
    const opening = navigation.openLead()
    await Promise.resolve()
    expect(ctx.layout.selectPanel).toHaveBeenCalledExactlyOnceWith(null)
    if (selected === lead) expect(ctx.uiWorkspace.openSession).not.toHaveBeenCalled()
    else {
      expect(ctx.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith(lead)
      current.set({ key: lead })
    }
    expect(ctx.sidebarRight.openTab).not.toHaveBeenCalled()
    mounted.set(lead)
    await opening
    expect(ctx.sidebarRight.openTab).toHaveBeenCalledExactlyOnceWith('orchestratorBoard', {
      params: { sessionId: lead, view: 'board' },
    })
    navigation.dispose()
  })

  it('冷启动等主会话与右栏均就绪才恢复一次，普通会话不被抢占', async () => {
    const { ctx, navigation, mounted } = host()
    mounted.set(undefined)
    navigation.start()
    await Promise.resolve()
    expect(ctx.sidebarRight.openTab).not.toHaveBeenCalled()
    mounted.set(lead)
    mounted.set(lead)
    expect(ctx.sidebarRight.openTab).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(ctx.sidebarRight.openTab).toHaveBeenCalledOnce()
    expect(ctx.remote.orchestrator.openLead).not.toHaveBeenCalled()
    navigation.dispose()
    const regular = host()
    regular.current.set({ key: child })
    regular.navigation.start()
    await Promise.resolve()
    regular.current.set({ key: lead })
    expect(regular.ctx.sidebarRight.openTab).not.toHaveBeenCalled()
    expect(regular.ctx.uiWorkspace.openSession).not.toHaveBeenCalled()
    regular.navigation.dispose()
  })

  it('同步期间点击只排队一次，列表可用后再请求绑定，卸载清理等待', async () => {
    const { ctx, navigation } = host()
    const list = ctx.sessions.list
    const ready = list.getSnapshot()
    list.set({ ...ready, phase: 'loading' })
    const opening = navigation.openLead()
    expect(navigation.openLead()).toBe(opening)
    expect(ctx.remote.orchestrator.openLead).not.toHaveBeenCalled()
    list.set(ready)
    await opening
    expect(ctx.remote.orchestrator.openLead).toHaveBeenCalledOnce()
    list.set({ ...ready, phase: 'loading' })
    const next = navigation.openLead()
    navigation.dispose()
    await expect(next).rejects.toThrow('取消')
    expect(list.listeners.size).toBe(0)
  })

  it('DSH 自动选中空白主控时优先复用有内容的主控', async () => {
    const {ctx, navigation, current, mounted} = host()
    const list = ctx.sessions.list.getSnapshot()
    Object.assign(list.byId[child], {blank: true, projectionValues: {agentPreset: LEAD_PRESET}})
    current.set({key:child})
    mounted.set(child)
    const open = navigation.openLead()
    await Promise.resolve()
    expect(ctx.uiWorkspace.openSession).toHaveBeenCalledWith(lead)
    current.set({key:lead})
    mounted.set(lead)
    await open
    expect(ctx.sidebarRight.openTab).toHaveBeenCalledWith('orchestratorBoard',expect.anything())
    navigation.show(lead, 'sched')
    expect(ctx.sidebarRight.openTab).toHaveBeenLastCalledWith('orchestratorSchedule',expect.anything())
    navigation.dispose()
  })

  it('连点复用已有主控，切走时取消旧接管并清理订阅', async () => {
    const {ctx, navigation, current, mounted} = host()
    current.set({key:child})
    mounted.set(child)
    const one = navigation.openLead()
    expect(navigation.openLead()).toBe(one)
    await Promise.resolve()
    expect(ctx.remote.orchestrator.openLead).toHaveBeenCalledOnce()
    expect(ctx.remote.orchestrator.openLead).toHaveBeenCalledWith({})
    expect(ctx.uiWorkspace.connectWorkspace).not.toHaveBeenCalled()
    expect(ctx.uiWorkspace.openSession).toHaveBeenCalledOnce()
    current.set({key:'elsewhere'})
    await expect(one).rejects.toThrow('取消')
    expect(mounted.listeners.size).toBe(0)
    navigation.dispose()
  })

  it('文件限定在所属子会话，异步结果不会打开到其他会话，卡片只传标识', async () => {
    const {ctx, navigation, current} = host()
    const resources = createResources(ctx, navigation, lead)
    for (const path of ['/etc/file','../x','a/../b','C:\\tmp\\a','\\server\\a']) {
      await expect(resources.file(conv, path, 'preview')).rejects.toThrow()
    }
    expect(ctx.remote.workspaceFiles.stat).not.toHaveBeenCalled()
    await resources.file(conv, '汇报 1.md', 'preview')
    expect(ctx.remote.workspaceFiles.stat).toHaveBeenCalledWith(child, '汇报 1.md')
    expect(ctx.sidebarRight.openResource).toHaveBeenCalledWith(expect.stringContaining('/session/child/'), {destination:'sidebar'})
    resources.display(conv, {...task, card:{title:'正文'}})
    expect(JSON.stringify(ctx.sidebarRight.openContent.mock.calls)).not.toContain('正文')
    const open = resources.file(conv, '汇报 1.md', 'preview')
    current.set({key:child})
    await expect(open).rejects.toThrow('来源会话')
    expect(ctx.sidebarRight.openResource).toHaveBeenCalledOnce()
    navigation.dispose()
  })

  it('只在主控原生交付事件的会话、序号、文件索引都匹配时提供下载', () => {
    const presented = [{ seq: 11, index: 1, path: '/work/收入明细.csv' }]
    const turns = new Map([[1, { data: new Map([['deliverables', {presented}]]) }]])
    const useChat = (select: Function) => select({timeline: {turns}})
    const render = (query: string) => renderToStaticMarkup(createElement(PresentedDownload, {
      sessionId: lead, useChat, actionUrl: 'api/present.open?' + query,
    }))
    expect(render('sessionId=lead&seq=11&index=1')).toContain('下载 收入明细.csv')
    for (const query of ['sessionId=child&seq=11&index=1', 'sessionId=lead&seq=12&index=1', 'sessionId=lead&seq=11&index=0']) {
      expect(render(query)).toBe('')
    }
  })

  it('折叠摘要显示当前步骤，收到独立进度时优先使用上报的短标题与正文', () => {
    const render = (changes: object) => renderToStaticMarkup(createElement(ProgressSummary, {
      task: snapshot([{ ...task, status: 'running', progressSteps: [
        { content: '核对收入', status: 'completed' }, { content: '整理差异', status: 'in_progress' },
      ], ...changes }]).tasks[0],
    }))
    expect(render({})).toContain('整理差异')
    const update = render({ header: '汇总', progressNote: '正在复核差异' })
    expect(update).toContain('汇总')
    expect(update).toContain('正在复核差异')
    expect(update).not.toMatch(/整理差异|核对收入|执行步骤/)
  })

  it('首次进度到达后替换启动提示，完成后只展示结果', () => {
    const render = (changes: object) => {
      const current = snapshot([{...task, ...changes}]).tasks[0]
      const summary = current.status === 'running' || current.status === 'queued'
        ? renderToStaticMarkup(createElement(ProgressSummary, { task: current })) : ''
      return summary + renderToStaticMarkup(createElement(LatestTask, {
        task: current, status: current.status, interaction: {} as never, file: () => null, display: vi.fn(),
      }))
    }
    expect(render({status: 'queued'})).toContain('正在等待任务启动')
    expect(render({status: 'running'})).toContain('正在等待首条进度')
    const progress = {header: '核对收入', progressNote: '已核对专线收入', progressSteps: [{content: '专线', status: 'completed'}]}
    const live = render({...progress, status: 'running'})
    expect(live).toContain('已核对专线收入')
    expect(live).toContain('已完成 1 / 1')
    expect(live).not.toContain('等待首条进度')
    const final = render({...progress, result: '收入明细已生成'})
    expect(final).toContain('收入明细已生成')
    expect(final).not.toContain('已核对专线收入')
  })

  it('待答替换进度，展开和折叠都不会显示旧摘要或步骤', () => {
    const state = createBoardView()
    const running = { ...task, status: 'running', header: '开始策划', progressNote: '正在整理大纲',
      progressSteps: [{ content: '核对原始需求', status: 'in_progress' }] }
    const render = () => renderToStaticMarkup(createElement(Board, {
      view: 'board', state, sessionId: lead, interaction: {},
    } as Parameters<typeof Board>[0]))
    const view = vi.spyOn(board, 'useBoard')
    try {
      const setTask = (current: object) => view.mockReturnValue({
        data: indexSnapshot(snapshot([current]), lead), error: undefined, refresh: { current: undefined },
      })
      state.collapsed.set(conv.id, false)
      setTask(running)
      expect(render()).toContain('class="dsho-activity"><div class="dsho-progress"')
      expect(render()).toContain('执行步骤')

      // 待答可能先于原始任务状态刷新，优先使用投影后的看板状态。
      setTask({ ...running, pendingRequests: [{ requestId: 'q', title: '确认 PPT 大纲' }] })
      for (const collapsed of [false, true]) {
        state.collapsed.set(conv.id, collapsed)
        const html = render()
        expect(html).toContain('class="dsho-activity"><button')
        expect(html).toContain('确认 PPT 大纲')
        expect(html).not.toMatch(/正在整理大纲|开始策划|核对原始需求|执行步骤|dsho-progress/)
      }
    } finally {
      view.mockRestore()
    }
  })

  const process = { kind: 'turn-process', data: { turn: 1 } }
  const trigger = { kind: 'turn-trigger', id: 'notice', data: { source: { kind: 'orchestrator' } }, location: { turn: { turn: 1 } } }
  const chat = (nodes: Record<string, any>) => {
    const keys = Object.keys(nodes)
    return { nodes: { get: (key: string) => nodes[key] }, locations: { getTurn: (turn: number) => turn === 1 ? keys : [] } }
  }

  it('回投无需等待正文，仅在同轮存在过程行且来源唯一时移动', () => {
    const snapshot = chat({ process, trigger })
    expect(sourceForTurn(snapshot, 1)).toBe('notice')
    expect(sourceForTurn(snapshot, 2)).toBeUndefined()
    expect(sourceForTurn(chat({ trigger }), 1)).toBeUndefined()
    expect(sourceForTurn(chat({ process, trigger, second: { ...trigger, id: 'other' } }), 1)).toBeUndefined()
    expect(sourceForTurn(chat({ process, trigger: { ...trigger, data: { source: { kind: 'schedule' } } } }), 1)).toBeUndefined()
  })

  const entries = [process, trigger].map(({ kind }) => ({
    options: { key: kind }, module: '@deepseek-ai/dsh-client-ui-chat', locale: 'chat',
    component: () => createElement('button', null, kind),
  }))

  it('左栏和搜索只排除绑定 ID，其他主会话、子会话及原始索引均保留', () => {
    const list = { ids: [lead, child, 'old'], byId: { lead: {}, child: {}, old: {} } }
    expect(sidebarSessions(list, null)).toBe(list)
    expect(sidebarSessions(list, lead)).toEqual({ ids: [child, 'old'], byId: { child: {}, old: {} } })
    expect(list.ids).toContain(lead)
    expect(list.byId.lead).toBeDefined()
  })

  it('原生预设和默认设置过滤司南，保留其他选项与标题。卸载后恢复原生消息底栏', () => {
    const register = vi.fn((_options, _component) => vi.fn())
    const footer = { module: '@deepseek-ai/dsh-client-ui-chat', children: {}, options: { key: 'turn-tail' },
      component: (props: any) => createElement('span', null, props.useAccess('session/fork') ? '分叉' : '受保护') }
    const original = footer.component
    const settings = { module: '@deepseek-ai/dsh-client-ui-agent-preset', options: { id: 'agent-presets' },
      component: (props: any) => createElement('span', null, props.useAgentPresetSection(
        state => state.rows.map(row => row.id).join(','))) }
    const label = { module: settings.module, options: { id: 'agent-preset' },
      component: () => createElement('span', null, '原生模式') }
    const originalSettings = settings.component
    const slots = {
      inject: (_: string, run: () => unknown) => run(), subscribe: () => vi.fn(), register,
      entries: (name: string) => ({
        'conversation.chat.node': [footer],
        'settings.section': [settings],
        'conversation.session.header.actions': [label],
        'conversation.hero.agentPreset': [{ module: settings.module, options: {},
          component: (props: any) => createElement('span', null, props.useAgentPresetSeat(
            state => state.options.map(row => row.id).join(','))) }],
      })[name] ?? [],
    }
    const { navigation } = host()
    const dispose = installLeadSurfaces(slots, navigation.binding, props => props.preset)
    expect(register).toHaveBeenCalledOnce()
    expect(register.mock.calls[0][0].name).toBe('conversation.hero.agentPreset')
    const rows = [LEAD_PRESET, 'standard', 'worker'].map(id => ({ id }))
    for (const [opt, View] of [...register.mock.calls, [{ name: 'settings.section' }, settings.component],
      [{ name: 'conversation.session.header.actions' }, label.component]] as const) {
      const render = (preset: string) => renderToStaticMarkup(createElement(View, {
        preset, useAgentPresetSeat: (select: Function) => select({ current: preset, options: rows }),
        useAgentPresetSection: (select: Function) => select({ rows }),
      }))
      if (opt.name === 'conversation.session.header.actions') expect(render(LEAD_PRESET)).toContain('data-lead="true"')
      else expect(render('standard')).toBe('<span>standard,worker</span>')
      if (opt.name === 'conversation.hero.agentPreset') expect(render(LEAD_PRESET)).toBe('')
    }
    const tail = (preset: string) => renderToStaticMarkup(createElement(footer.component, { preset, useAccess: () => true }))
    expect(tail(LEAD_PRESET)).toContain('受保护')
    expect(tail('worker')).toContain('分叉')
    dispose()
    expect(footer.component).toBe(original)
    expect(settings.component).toBe(originalSettings)
    navigation.dispose()
  })

  function setupChatRows() {
    const register = vi.fn((_options, _component) => vi.fn())
    const slots = { inject: (_: string, run: () => unknown) => run(), entries: () => entries, subscribe: () => vi.fn(), register }
    const dispose = installCitations(slots, () => ({ sessionId: lead }) as any, props => props.preset)
    const render = (node: typeof process | typeof trigger, nodes: Record<string, unknown>, preset: string = LEAD_PRESET) => {
      const view = register.mock.calls.find(([options]) => options.key === node.kind)![1]
      const useChat = (select: Function) => select(chat({ process, ...nodes }))
      return renderToStaticMarkup(createElement(view, { preset, node, useChat }))
    }
    return { render, dispose }
  }

  it('归档来源不再占用会话列表，历史回投保留标题且不能跳转', () => {
    const { render, dispose } = setupChatRows()
    const data = indexSnapshot(snapshotResultSchema.parse({
      ...snapshot([], []),
      archivedSources: [{ id: conv.id, parentSessionId: lead, childSessionId: child,
        title: conv.title, messageIds: [delivery.messageId] }],
    }), lead)
    const view = vi.spyOn(board, 'useBoard').mockReturnValue({ data, error: undefined, refresh: { current: vi.fn() } })
    try {
      expect(data.rows).toHaveLength(0)
      const row = render(process, { trigger })
      expect(row).toContain('经营汇报 · 已归档')
      expect(row).not.toContain('<button type="button" class="dsho-source')
      expect(render(trigger, { trigger })).toBe('')
    } finally {
      view.mockRestore()
      dispose()
    }
  })

  it('回投时折叠按钮与普通回复同序，子会话入口紧随其后且只出现一次', () => {
    const { render, dispose } = setupChatRows()
    const data = indexSnapshot(snapshot([{ ...task, delivery }]), lead)
    const view = vi.spyOn(board, 'useBoard').mockReturnValue({ data, error: undefined, refresh: { current: vi.fn() } })
    try {
      const row = render(process, { trigger })
      expect(row).toMatch(/class="dsho-avatar".*<button>turn-process<\/button><button type="button" class="dsho-source"/)
      expect(row.match(/class="dsho-source"/g)).toHaveLength(1)
      expect(row).toContain(conv.title)
      expect(render(trigger, { trigger })).toBe('')
    } finally {
      view.mockRestore()
      dispose()
    }
  })

  it('主控在轮次开始、思考、工具调用和输出正文时均显示一个图标，子会话保留原样', () => {
    const { render, dispose } = setupChatRows()
    const original = '<button>turn-process</button>'
    expect(render(process, {}, 'worker')).toBe(original)
    expect(render(trigger, { trigger })).toBe('<button>turn-trigger</button>')
    const started = render(process, {})
    expect(started.match(/class="dsho-mark"/g)).toHaveLength(1)
    expect(started).toMatch(/class="dsho-turn".*class="dsho-avatar".*<button>turn-process<\/button><\/div>$/)
    for (const kind of ['reasoning', 'tool-call', 'text']) {
      const step = { kind: 'assistant-step', data: { blocks: [{ kind, text: '内容' }] } }
      expect(render(process, { step })).toBe(started)
    }
    dispose()
  })

  it('原生来源与过程槽位成组接管，第三方接管任一槽位时同时释放', () => {
    const listeners = new Set<() => void>()
    const dispose = vi.fn()
    const current = entries.slice(0, 1)
    const slots = { inject: (_: string, fn: () => unknown) => fn(), entries: () => current,
      subscribe: (_: string, fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) }, register: vi.fn(() => dispose) }
    const cleanup = installCitations(slots, vi.fn(), vi.fn())
    expect(slots.register).not.toHaveBeenCalled()
    current.push(entries[1])
    listeners.forEach(fn => fn())
    expect(slots.register).toHaveBeenCalledTimes(2)
    current.push({ ...entries[0], module: 'other' })
    listeners.forEach(fn => fn())
    expect(dispose).toHaveBeenCalledTimes(2)
    cleanup()
    expect(dispose).toHaveBeenCalledTimes(2)
    expect(listeners.size).toBe(0)
  })
})
