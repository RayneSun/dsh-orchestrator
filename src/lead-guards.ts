import { symbols, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { accessibleLeadWorkspace } from './lead-session.ts'
import { LEAD_PRESET } from './workers/catalog.ts'

function reserved(message = '司南仅可通过左侧「司南」入口打开') {
  return new RemoteError('gateway/bad-request', message, {})
}

// RC3 没有创建、切换预设或分叉前的拦截事件。仅装饰当前 profile 的服务实例，
// 保留调用方的 Cordis 作用域和原生鉴权。卸载时不覆盖后装插件的修改。
function wrap<T extends object, K extends keyof T>(service: T, key: K, decorate: (original: T[K]) => T[K]) {
  const target = (Reflect.get(service, symbols.original) ?? service) as T
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  const method = decorate(target[key])
  Object.defineProperty(target, key, { configurable: true, writable: true, value: method })
  return () => {
    if (target[key] !== method) return
    if (descriptor) Object.defineProperty(target, key, descriptor)
    else Reflect.deleteProperty(target, key)
  }
}

export function installLeadGuards(ctx: Context, binding: () => string | undefined,
  maintenance: (sessionId: string, cwd?: string) => boolean) {
  const controller = ctx.sessionController
  const presets = ctx.agentPresets
  // 只给插件内部串行的 openLead 保留原生创建能力，RPC 不接受旁路参数。
  const createLead = controller.create.bind(controller)
  const disposers: (() => void)[] = []
  const dispose = () => { while (disposers.length) disposers.pop()!() }
  try {
    disposers.push(wrap(controller, 'create', original => async function (request) {
      const bound = binding()
      const { sessionId, agentPreset } = request
      if (agentPreset === LEAD_PRESET) {
        if (sessionId && maintenance(sessionId, request.cwd)) return original.call(this, request)
        // DSH 恢复上次选中的空白会话时会再次调用 create，不能让它回落到新建。
        if (bound && sessionId === bound && request.workspaceId && request.cwd === undefined
          && accessibleLeadWorkspace(ctx, sessionId, request.workspaceId)) {
          return { sessionId, agentPreset }
        }
        throw reserved()
      }
      // 新会话可能指定复用空白司南。只解除本次复用，保留其他创建参数。
      const reuse = bound && sessionId === bound
      const fallback = !agentPreset && presets.defaultId === LEAD_PRESET
      if (!reuse && !fallback) return original.call(this, request)
      const input = { ...request }
      if (reuse) delete input.sessionId
      if (fallback) input.agentPreset = 'standard'
      return original.call(this, input)
    }))
    disposers.push(wrap(presets, 'select', original => async function (agent: Agent, preset: string) {
      const bound = binding()
      if ((!!bound && agent.id === bound) !== (preset === LEAD_PRESET)) throw reserved()
      return original.call(this, agent, preset)
    }))
    disposers.push(wrap(controller, 'fork', original => async function (request) {
      if (request.sessionId === binding()) throw reserved('司南会话不支持分叉')
      const query = ctx.get('sessionQuery')
      if (query) {
        using source = await query.observeSession(request.sessionId as SessionId)
        if (source.projections?.values.agentPreset === LEAD_PRESET) throw reserved('司南会话不支持分叉')
      }
      return original.call(this, request)
    }))
    return { createLead, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
