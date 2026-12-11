import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { scopeParentOf, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { commonWorkerToolNames } from '../capabilities.ts'
import { capabilityModulesChanged } from './modules.ts'

const builtin = new Set(commonWorkerToolNames)

export async function acquireStandardScope(host: Context) {
  try { return await host.agentPresets.acquireScope('standard') }
  catch { return undefined }
}

/** Only borrow tool definitions that can run outside their original preset's step. */
export async function installStandardTools(host: Context, agent: Agent, names: () => ReadonlySet<string>, keep: (dispose: () => unknown) => void,
  native = builtin, inherit = true) {
  const tools = agent.ctx.tools
  const installed = new Map<string, { source: ToolDefinition; dispose: () => void }>()
  let standardKey: ScopeKey | undefined
  let disposed = false
  let pending: Promise<void> | undefined
  let dirty = false

  const remove = (name: string) => {
    const entry = installed.get(name)
    installed.delete(name)
    entry?.dispose()
  }

  const isNative = (name: string) => native.has(name) || (inherit && !!tools.get(name, scopeParentOf(agent)))
  const reconcile = () => {
    const selected = new Map<string, ToolDefinition>()
    if (standardKey) for (const name of names()) {
      if (isNative(name)) continue
      const tool = tools.executable(name, standardKey)
      if (tool && (installed.has(name) || !tools.get(name, agent))) selected.set(name, tool)
    }
    for (const [name, entry] of installed) {
      if (selected.get(name) !== entry.source) remove(name)
    }
    for (const [name, source] of selected) {
      if (installed.has(name)) continue
      const current = async () => {
        const lease = await acquireStandardScope(host)
        if (lease && !disposed && names().has(name) && !isNative(name)
          && tools.executable(name, lease.key) === source) return lease
        await lease?.[Symbol.asyncDispose]()
        return undefined
      }
      const dispose = tools.register({
        ...source,
        async execute(args, exec) {
          await using lease = await current()
          exec.signal.throwIfAborted()
          if (!lease) throw new Error('标准模式工具已不可用')
          return await source.execute(args, exec)
        },
      }, { when: async () => {
        await using lease = await current()
        return !!lease
      } })
      installed.set(name, { source, dispose })
    }
  }

  const refresh = () => {
    if (disposed) return
    dirty = true
    pending ??= Promise.resolve().then(async () => {
      try {
        while (dirty && !disposed) {
          dirty = false
          try {
            await using standard = await acquireStandardScope(host)
            if (disposed) return
            // Keep the key for synchronous volatile updates. Holding a lease here
            // would keep a retired preset alive and delay its tools/change event.
            standardKey = standard?.key
            reconcile()
          }
          catch (error) { host.logger.warn(`orchestrator: standard tool registration failed: ${String(error)}`) }
        }
      } finally { pending = undefined }
    })
    return pending
  }
  const offTools = host.on('tools/change', refresh)
  const changed = () => {
    reconcile()
    return refresh()
  }
  const offConfig = host.on('loader/volatile-update', paths => { if (capabilityModulesChanged(paths)) return changed() })
  const offBundles = host.on('orchestrator/bundle-modules-changed', changed)
  keep(() => {
    disposed = true
    offConfig()
    offBundles()
    offTools()
    for (const name of installed.keys()) remove(name)
    return pending
  })
  await refresh()
}
