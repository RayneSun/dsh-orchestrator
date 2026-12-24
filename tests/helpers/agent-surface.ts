import type { Agent } from '@deepseek-ai/dsh-agent'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { createScope } from '@deepseek-ai/dsh-scope'
import { defineTool, ToolsService } from '@deepseek-ai/dsh-tools'
import { apply as nativeRegistry } from '@deepseek-ai/dsh-tool-registry-native'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** 使用真实 rc.1 注册表、scope 链与原生执行器，避免 mock 自证过滤语义。 */
export async function agentSurface(providers: Record<string, unknown> = {}) {
  const root = new Context()
  for (const [name, value] of Object.entries(providers)) root.provide(name, value)
  const fibers = []
  for (const plugin of [PersistedSessionData, SessionProjectionRegistry, SessionStore, SystemPrompt, ToolsService]) {
    const fiber = root.plugin(plugin, {})
    fibers.push(fiber)
    await fiber
  }
  let dependencyFiber: ReturnType<Context['inject']>
  const ctx = await new Promise<Context>(resolve => {
    dependencyFiber = root.inject(['tools', 'systemPrompt', 'sessionData', 'sessions', ...Object.keys(providers)], ctx => { resolve(ctx) })
  })
  nativeRegistry(ctx)
  const preset = {}
  const presetScope = createScope(ctx, preset)
  const agent = { options: {}, inbox: { nextTurn: [], nextStep: [], splice: () => [] }, session: { id: 'lead', header: { cwd: '/tmp' }, surface: { nodes: [] } }, ctx: undefined as Context }
  const scope = createScope(ctx, agent, { parent: preset })
  agent.ctx = scope.ctx
  const createSession = async (id: string) => {
    const data = await ctx.sessionData.create(id as SessionId, { cwd: '/tmp' })
    const store = agent.ctx.sessions
    const session = store.prepare(data, { mode: 'create' })
    const detach = store.enter(session)
    scope.ctx.effect(() => detach)
    store.announce(session)
    return session
  }
  const register = (name: string, target = ctx) => target.tools.register(defineTool({
    name, description: name, parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] }, execute: async () => name,
  }))
  return {
    ctx, agent: agent as unknown as Agent, presetScope, register, createSession,
    names: () => ctx.tools.getAll(agent).map(tool => tool.name).sort(),
    dispose: async () => {
      await scope.dispose()
      await presetScope.dispose()
      await dependencyFiber.dispose()
      for (const fiber of fibers.reverse()) await fiber.dispose()
    },
  }
}
