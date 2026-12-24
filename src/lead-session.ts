import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { NAVI_ENGLISH_NAME, NAVI_NAME } from './identity.ts'
import { LEAD_PRESET } from './workers/catalog.ts'

export function accessibleLeadWorkspace(ctx: Context, id: SessionId, workspaceId?: string) {
  const registry = ctx.get('workspaceRegistry')
  const access = ctx.get('remoteAccess')
  if (!registry || !access || registry.archivedSessionIds.includes(id)) return
  const workspaces = workspaceId ? [registry.get(workspaceId)] : registry.list()
  const owner = workspaces.find(w => w?.sessionIds.includes(id) && access.allows({ kind: 'workspace', id: w.id }))
  if (owner && access.allows({ kind: 'session', id })) return owner
}

/** 只认领当前调用者可访问的工作区根会话。归档、权限变化时不另建主控。 */
export async function resolveLeadSession(ctx: Context, bound: string | undefined,
  parents: () => Set<string>, maintenance: (string | undefined)[],
  create = ctx.sessionController.create.bind(ctx.sessionController)): Promise<string> {
  const registry = ctx.get('workspaceRegistry')
  const access = ctx.get('remoteAccess')
  const query = ctx.get('sessionQuery')
  if (!registry || !access || !query) throw Error('工作区尚未就绪')
  const controller = ctx.sessionController

  // 列表中的冷会话可能只有标题缓存。使用 DSH 实际预设投影，包含空白页切换过的预设。
  async function observe(id: SessionId) {
    using observation = await query.observeSession(id)
    return observation.projections?.values
  }

  async function initialize(workspaceId: string, sessionId?: SessionId) {
    const created = await create({ workspaceId, agentPreset: LEAD_PRESET, ...(sessionId ? { sessionId } : {}) })
    if (created.agentPreset !== LEAD_PRESET) throw Error(`${NAVI_NAME}预设未就绪`)
    return created.sessionId
  }

  if (bound) {
    const id = bound as SessionId
    const owner = accessibleLeadWorkspace(ctx, id)
    if (!owner || maintenance.includes(id)) {
      throw Error(`无法打开${NAVI_NAME}的固定会话，请检查归档状态和工作区访问权限`)
    }
    let values = await observe(id)
    for (const ms of [50, 150, 350]) {
      if (values?.agentPreset !== undefined) break
      await delay(ms)
      values = await observe(id)
    }
    if (values?.agentPreset === undefined) throw Error('会话预设尚未加载')
    if (values.agentPreset === LEAD_PRESET) return id
    // DSH 可能把从未发送消息的主控复用成普通新会话。绝不覆盖用户已经开始的对话。
    if (values.sessionListMetadata?.blank) return initialize(owner.id, id)
    throw Error(`${NAVI_NAME}固定会话的预设已更改，请检查会话设置`)
  }

  // RC3 按真实路径复用工作区。首次绑定不受前端当前项目、最近访问顺序影响。
  const path = join(homedir(), NAVI_ENGLISH_NAME)
  try {
    await mkdir(path, { recursive: true, mode: 0o700 })
  } catch (cause) {
    throw Error(`无法创建司南工作区 ${path}，请检查同名文件或目录权限`, { cause })
  }
  const workspace = await registry.create(path)
  if (!access.allows({ kind: 'workspace', id: workspace.id })) throw Error('无法访问司南工作区')
  if (workspace.sessionIds.length) {
    const { items } = await controller.list({}, new AbortController().signal)
    const members = new Set(workspace.sessionIds)
    const archived = new Set(registry.archivedSessionIds)
    const existing = parents()
    const rank = (s: typeof items[number]) => existing.has(s.sessionId) ? 2 : s.blank ? 0 : 1
    for (const s of items.toSorted((a, b) => rank(b) - rank(a) || b.updatedAt - a.updatedAt)) {
      if (!members.has(s.sessionId) || s.parentSessionId || maintenance.includes(s.sessionId)
        || archived.has(s.sessionId) || s.formatStatus === 'migration-required'
        || !access.allows({ kind: 'session', id: s.sessionId })) continue
      const preset = s.projections?.values.agentPreset ?? (await observe(s.sessionId))?.agentPreset
      if (preset === LEAD_PRESET) return s.sessionId
    }
  }
  return initialize(workspace.id)
}
