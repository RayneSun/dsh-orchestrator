import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { NAVI_NAME } from './identity.ts'
import { LEAD_PRESET } from './workers/catalog.ts'

/** 只认领当前调用者可访问的工作区根会话。归档、权限变化时不另建主控。 */
export async function resolveLeadSession(ctx: Context, workspaceId: string | undefined, bound: string | undefined,
  parents: () => Set<string>): Promise<string> {
  const registry = ctx.get('workspaceRegistry')
  const access = ctx.get('remoteAccess')
  const query = ctx.get('sessionQuery')
  if (!registry || !access || !query) throw Error('工作区尚未就绪')
  const spaces = registry.list().filter(w => access.allows({ kind: 'workspace', id: w.id }))
  const archived = new Set(registry.archivedSessionIds)
  const controller = ctx.sessionController

  // 列表中的冷会话可能只有标题缓存。使用 DSH 实际预设投影，包含空白页切换过的预设。
  async function observe(id: SessionId) {
    using observation = await query.observeSession(id)
    return observation.projections?.values
  }

  let reuse: SessionId | undefined
  let workspace = spaces.find(w => w.id === workspaceId)
  if (bound) {
    const id = bound as SessionId
    const owner = spaces.find(w => w.sessionIds.includes(id))
    if (!owner || archived.has(id) || !access.allows({ kind: 'session', id })) {
      throw Error(`无法打开${NAVI_NAME}的固定会话，请检查归档状态和工作区访问权限`)
    }
    const values = await observe(id)
    if (values?.agentPreset === undefined) throw Error('会话预设尚未加载')
    if (values.agentPreset === LEAD_PRESET) return id
    // DSH 可能把从未发送消息的主控复用成普通新会话。绝不覆盖用户已经开始的对话。
    if (values.sessionListMetadata?.blank) {
      workspace = owner
      reuse = id
    } else if (parents().has(id)) {
      throw Error(`${NAVI_NAME}固定会话的预设已更改，请检查会话设置`)
    }
  }
  if (!reuse) {
    const { items } = await controller.list({}, new AbortController().signal)
    const members = new Set(spaces.flatMap(w => w.sessionIds))
    const existing = parents()
    const rank = (s: typeof items[number]) => existing.has(s.sessionId) ? 2 : s.blank ? 0 : 1
    for (const s of items.toSorted((a, b) => rank(b) - rank(a) || b.updatedAt - a.updatedAt)) {
      if (s.parentSessionId || !members.has(s.sessionId) || archived.has(s.sessionId) || s.formatStatus === 'migration-required') continue
      const preset = s.projections?.values.agentPreset ?? (await observe(s.sessionId))?.agentPreset
      if (preset === LEAD_PRESET) return s.sessionId
    }
  }
  if (!workspace) throw Error(`请先选择工作区，再打开${NAVI_NAME}`)
  const created = await controller.create({ workspaceId: workspace.id, agentPreset: LEAD_PRESET,
    ...(reuse ? { sessionId: reuse } : {}) })
  if (created.agentPreset !== LEAD_PRESET) throw Error(`${NAVI_NAME}预设未就绪`)
  return created.sessionId
}
