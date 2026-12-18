import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createScope, scopeOf, scopeParentOf, type Scope, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type { MemoryRuntime } from './runtime.ts'

/** The preset mount also exposes the abilities to Standard's catalog with no active session. */
export function registerStandardMemory(host: Context, memory: MemoryRuntime) {
  const mounts = new Map<ScopeKey, Scope>()
  const grants = new Map<Agent, () => unknown>()
  let stopped = false
  let dirty = false
  let pending: Promise<void> | undefined

  function mount(key: ScopeKey) {
    if (stopped || mounts.has(key)) return
    const scope = createScope(host, key)
    mounts.set(key, scope)
    scope.ctx.effect(() => {
      const releases: Array<() => unknown> = []
      memory.mount(scope.ctx, 'standard', dispose => releases.push(dispose))
      return () => Promise.all(releases.reverse().map(dispose => dispose())).then(() => undefined)
    }, 'orchestrator: Standard memory scope')
  }

  function attach(agent: Agent) {
    if (host.agentPresets.composedPreset(agent.ctx) !== 'standard') {
      grants.get(agent)?.()
      grants.delete(agent)
      return
    }
    const scope = scopeOf(agent.ctx)
    const key = scope && scopeParentOf(scope)
    if (key) mount(key)
    if (!grants.has(agent)) memory.grant(agent, dispose => grants.set(agent, dispose))
    return key
  }

  async function acquire() {
    try { return await host.agentPresets.acquireScope('standard') }
    catch (error) {
      const code = (error as { code?: string })?.code
      if (code !== 'agent-preset/not-found' && code !== 'agent-preset/invalid') throw error
    }
  }

  function refresh() {
    if (stopped) return
    dirty = true
    pending ??= Promise.resolve().then(async () => {
      while (dirty && !stopped) {
        dirty = false
        await using preset = await acquire()
        if (stopped) return
        if (preset) mount(preset.key)
        const active = new Set(host.agents.list().map(attach))
        active.add(preset?.key)
        for (const [key, scope] of mounts) {
          if (active.has(key)) continue
          mounts.delete(key)
          await scope.dispose()
        }
      }
    }).catch(error => host.logger.warn(`Orchestrator: cannot register Standard memory: ${String(error)}`))
      .finally(() => { pending = undefined })
    return pending
  }

  const listeners = [
    host.on('agent/created', async ({ agent }) => { attach(agent) }),
    host.on('agent/disposed', ({ agent }) => { grants.get(agent)?.(); grants.delete(agent); void refresh() }),
    host.on('agent-preset/selected', id => {
      const agent = host.agents.get(id)
      if (agent) attach(agent)
      void refresh()
    }),
    host.on('tools/change', refresh),
  ]
  void refresh()
  return async () => {
    stopped = true
    for (const dispose of listeners) dispose()
    for (const dispose of grants.values()) dispose()
    await pending
    await Promise.all([...mounts.values()].map(scope => scope.dispose()))
  }
}
