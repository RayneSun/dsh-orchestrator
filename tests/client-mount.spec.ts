import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.tsx'

function createHarness() {
  const snapshot = vi.fn(async () => ({ ok: true as const, value: { conversations: [], tasks: [] } }))
  const rootRemote = {
    $mount: vi.fn(async () => vi.fn(async () => undefined)),
    $on: vi.fn(() => vi.fn()),
  }
  Object.defineProperty(rootRemote, 'orchestrator', {
    get() { throw new Error('cannot get property "orchestrator" without inject') },
  })

  const entries: Array<{ name: string; options: any; component: unknown }> = []
  const tabDispose = vi.fn()
  const slotDisposes = [vi.fn(), vi.fn(), vi.fn(), vi.fn()]
  const scopedRemote = { ...rootRemote, orchestrator: { snapshot } }
  const uiWorkspace = { openSession: vi.fn() }
  const sidebarRight = { openTab: vi.fn(), active: vi.fn(), isExpanded: vi.fn(() => false) }
  const interaction = { RequestView: vi.fn(), CardDialog: vi.fn(), DisplayView: vi.fn(), LegacyCardView: vi.fn() }

  const scoped: any = {
    remote: scopedRemote,
    get: vi.fn((name: string) => name === 'dshInteractionClient' ? interaction : undefined),
    uiWorkspace,
    sidebarRight,
    sidebarRightTabs: { register: vi.fn(() => tabDispose) },
    configForms: {
      get: vi.fn(() => ({})),
      whileServed: vi.fn((_namespaces: string[], register: () => unknown) => register()),
    },
    effect: vi.fn((dispose: () => unknown) => { void dispose() }),
    slots: {
      inject: vi.fn((name: string, factory: () => unknown) => {
        factory()
        const index = entries.findIndex(entry => entry.name === name)
        return slotDisposes[index]
      }),
      register: vi.fn((options: any, component: unknown) => {
        entries.push({ name: options.name, options, component })
        return slotDisposes[entries.length - 1]
      }),
    },
  }

  const root: any = {
    remote: rootRemote,
    inject: vi.fn((_deps: string[], callback: (ctx: any) => void) => {
      callback(scoped)
      return Object.assign(Promise.resolve(), { dispose: vi.fn(async () => undefined) })
    }),
  }
  return { root, entries, snapshot, sidebarRight, scoped, interaction }
}

describe('client orchestrator mount', () => {
  it('在 remote.orchestrator inject 子作用域注册看板，并把命名空间显式传入组件', async () => {
    const harness = createHarness()
    await apply(harness.root as any)

    expect(harness.root.remote.$mount).toHaveBeenCalledOnce()
    expect(harness.root.inject).toHaveBeenCalledTimes(2)
    expect(harness.root.inject.mock.calls[0]![0]).toEqual(['remote.session', 'remote.orchestrator'])
    expect(harness.root.inject.mock.calls[1]![0]).toEqual(expect.arrayContaining(['remote.orchestrator', 'dshInteractionClient']))
    expect(() => harness.root.remote.orchestrator).toThrow('without inject')
    expect(harness.entries).toContainEqual(expect.objectContaining({
      name: 'plugins.item',
      options: expect.objectContaining({ id: '@cmjt/dsh-orchestrator/settings', label: expect.any(Function) }),
    }))
    expect(harness.entries.some(entry => entry.name === 'plugins.row.config')).toBe(false)
    expect(harness.scoped.configForms.get).toHaveBeenCalledWith('may-dsh-orchestrator')

    const body = harness.entries.find(
      entry => entry.name === 'sidebar.right.pane.tab' && entry.options.key === '@cmjt/dsh-orchestrator/board',
    )
    expect(body).toBeDefined()
    const props = body!.options.inject('parent-session')
    expect(props.orchestrator.snapshot).toBe(harness.snapshot)
    expect(await props.orchestrator.snapshot({ parentSessionId: 'parent-session' })).toMatchObject({ ok: true })
    expect(props.remoteEvents.$on).toBe(harness.scoped.remote.$on)
    expect(props.uiWorkspace.openSession).toBe(harness.scoped.uiWorkspace.openSession)
    expect(props.interaction).toBe(harness.interaction)
    expect(harness.entries.some(entry => entry.name === 'shell.overlay')).toBe(false)

    const header = harness.entries.find(entry => entry.options.id === '@cmjt/dsh-orchestrator/header')
    const headerProps = header!.options.inject('parent-session')
    expect(headerProps.orchestrator.snapshot).toBe(harness.snapshot)
    expect(headerProps.remoteEvents.$on).toBe(harness.scoped.remote.$on)
    headerProps.sidebarRight.openTab('orchestratorBoard', {
      params: { sessionId: 'parent-session' },
    })
    expect(harness.sidebarRight.openTab).toHaveBeenCalledWith('orchestratorBoard', {
      params: { sessionId: 'parent-session' },
    })
  })
})
