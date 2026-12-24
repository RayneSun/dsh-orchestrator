import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.tsx'
import { configuredModules, parseModuleYaml, withBundleModules, type ModuleDocument } from '../src/workers/modules.ts'

vi.mock('@cmjt/dsh-interaction-core', () => ({ RequestView: vi.fn() }))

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
  const checkWorkerTools = vi.fn(async (_request: { target: string; tools: string[] }) => ({ ok: true, value: { missing: [] as string[] } }))
  const scopedRemote = { ...rootRemote, orchestrator: { snapshot, checkWorkerTools, leadBinding: vi.fn(async () => ({ ok: true, value: { sessionId: null } })) } }
  const getSnapshot = vi.fn(() => ({ value: { capabilityModules: [] as ModuleDocument[] }, revision: 1 }))
  const mutate = vi.fn(async (_ops: { op: string; path: string[]; value: ModuleDocument[] }[], _revision: number) => true)
  const uiWorkspace = { openSession: vi.fn() }
  const sidebarRight = { mounted: { subscribe: () => vi.fn(), getSnapshot: () => undefined }, openTab: vi.fn(), active: vi.fn(), isExpanded: vi.fn(() => false) }
  const interaction = { RequestView: vi.fn(), CardDialog: vi.fn(), DisplayView: vi.fn(), LegacyCardView: vi.fn() }

  const scoped: any = {
    remote: scopedRemote,
    on: vi.fn(() => vi.fn()),
    sessions: { list: { subscribe: () => vi.fn() } },
    provide: vi.fn(),
    uiSession: { adapter: { current: { getSnapshot: () => ({}), subscribe: () => vi.fn() } } },
    get: vi.fn((name: string) => name === 'dshInteractionClient' ? interaction : undefined),
    uiWorkspace,
    sidebarRight,
    sidebarRightTabs: { register: vi.fn(() => tabDispose) },
    configForms: {
      get: vi.fn(() => ({ getSnapshot, mutate })),
      whileServed: vi.fn((_namespaces: string[], register: () => unknown) => register()),
    },
    effect: vi.fn((dispose: () => unknown) => { void dispose() }),
    slots: {
      entries: () => [], subscribe: () => vi.fn(),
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
  return { root, entries, snapshot, sidebarRight, scoped, interaction, getSnapshot, mutate, checkWorkerTools }
}

describe('client orchestrator mount', () => {
  it('在 remote.orchestrator inject 子作用域注册看板，并把命名空间显式传入组件', async () => {
    const harness = createHarness()
    await apply(harness.root as any)

    expect(harness.scoped.remote.orchestrator.leadBinding).toHaveBeenCalledOnce()
    expect(harness.root.remote.$mount).toHaveBeenCalledOnce()
    expect(harness.root.inject).toHaveBeenCalledTimes(2)
    expect(harness.root.inject.mock.calls[0]![0]).toEqual(['remote.models', 'remote.orchestrator'])
    expect(harness.root.inject.mock.calls[1]![0]).toEqual(expect.arrayContaining(['remote.orchestrator', 'dshInteractionClient']))
    expect(() => harness.root.remote.orchestrator).toThrow('without inject')
    expect(harness.entries).toContainEqual(expect.objectContaining({
      name: 'plugins.item',
      options: expect.objectContaining({ id: '@cmjt/dsh-orchestrator/settings', label: expect.any(Function) }),
    }))
    expect(harness.entries.find(entry => entry.name === 'plugins.item')?.options.label()).toBe('司南(Navi)')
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
    expect(props.navigation.enterChild).toBeTypeOf('function')
    expect(props.resources.file).toBeTypeOf('function')
    expect(harness.entries.some(e => e.name === 'sidebar.session.action')).toBe(true)
    expect(harness.scoped.provide).toHaveBeenCalledWith('orchestratorNavigation', { mode: expect.any(Function) })
    expect(props.interaction.client).toBe(harness.interaction)
    expect(props.interaction.CardDialog).toBe(harness.interaction.CardDialog)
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

  it('用当前设置版本保存或删除单个模块，保留其他 YAML，并阻止覆盖外部修改', async () => {
    const harness = createHarness()
    const documents = ['first', 'second'].map(name => ({
      yaml: `# 原始 YAML\nschemaVersion: 1\nname: ${name}\ntargets: { worker: {} }\n`,
      enabled: [],
    }))
    harness.getSnapshot.mockReturnValue({ value: { capabilityModules: documents }, revision: 7 })
    await apply(harness.root)
    const { updateModule } = harness.entries.find(entry => entry.name === 'plugins.item')!.options.inject()
    const [previous, second] = configuredModules(documents)
    const next = {
      module: { ...previous.module, targets: { worker: { tools: ['read'], skills: ['genui'], context: '# 使用说明' } } },
      enabled: ['worker'],
    }
    expect(await updateModule({ previous, next })).toBeUndefined()
    expect(harness.checkWorkerTools).toHaveBeenCalledExactlyOnceWith({ target: 'worker', tools: ['read'] })
    const [[op], revision] = harness.mutate.mock.calls[0]
    expect(revision).toBe(7)
    expect(op.path).toEqual(['capabilityModules'])
    expect(op.value[1]).toEqual(documents[1])
    expect(configuredModules(op.value)[0]).toEqual(next)

    harness.getSnapshot.mockReturnValue({ value: { capabilityModules: op.value }, revision: 8 })
    expect(await updateModule({ previous })).toContain('已在其他地方修改')
    expect(harness.mutate).toHaveBeenCalledOnce()
    expect(await updateModule({ previous: second })).toBeUndefined()
    expect(harness.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['capabilityModules'], value: [op.value[0]] }], 8)
  })

  it('首次保存随包模块时记录其来源，并允许删除本地配置', async () => {
    const harness = createHarness()
    const yaml = 'schemaVersion: 1\nname: "@example/notes"\ntargets: { lead: { tools: [read] }, worker: { tools: [notes_read] } }\n'
    await apply(harness.root)
    const { updateModule } = harness.entries.find(entry => entry.name === 'plugins.item')!.options.inject()
    const [previous] = withBundleModules([], [parseModuleYaml(yaml)])
    expect(previous.enabled).toEqual(['lead', 'worker'])
    const next = { ...previous, enabled: ['worker'] }
    const toggle = { previous, next, fromBundleDefault: true }
    expect(await updateModule(toggle)).toBeUndefined()
    expect(harness.checkWorkerTools).not.toHaveBeenCalled()
    const [[{ value }]] = harness.mutate.mock.calls[0]
    expect(value[0].source).toBe('bundle')
    expect(configuredModules(value)).toEqual([next])
    harness.getSnapshot.mockReturnValue({ value: { capabilityModules: value }, revision: 2 })
    expect(await updateModule(toggle)).toContain('已在其他地方修改')
    expect(harness.mutate).toHaveBeenCalledOnce()
    expect(await updateModule({ previous: next })).toBeUndefined()
    expect(harness.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['capabilityModules'], value: [] }], 2)
  })

  it('立即保存已有配套的开关时保留原 YAML，保存失败时允许重试', async () => {
    const harness = createHarness()
    const document = { yaml: '# 手工注释\nschemaVersion: 1\nname: notes\ntargets: { worker: { tools: [read] } }\n', enabled: [] }
    harness.getSnapshot.mockReturnValue({ value: { capabilityModules: [document] }, revision: 2 })
    await apply(harness.root)
    const { updateModule } = harness.entries.find(entry => entry.name === 'plugins.item')!.options.inject()
    const [previous] = configuredModules([document])
    const edit = { previous, next: { ...previous, enabled: ['worker'] } }
    harness.mutate.mockResolvedValueOnce(false)
    expect(await updateModule(edit)).toContain('本次修改未保存')
    expect(await updateModule(edit)).toBeUndefined()
    expect(harness.checkWorkerTools).toHaveBeenLastCalledWith({ target: 'worker', tools: ['read'] })
    expect(harness.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['capabilityModules'], value: [{ ...document, enabled: ['worker'] }] }], 2)
  })
})
