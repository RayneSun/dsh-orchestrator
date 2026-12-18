import type { Agent } from '@deepseek-ai/dsh-agent'
import { setTimeout } from 'node:timers/promises'
import { leadCapabilities } from './capabilities.ts'
import { memoryWrites } from './memory/names.ts'

/** Lead 固定的继承工具清单。 */
export function leadToolAllowList(): string[] {
  return leadCapabilities.flatMap(capability => capability.tools)
}

/** 首方能力必须完整；异常退化为仅保留自身工具的路由会话。 */
export function installLeadToolPolicy(agent: Agent, warn: (message: string) => void, isCurrent = () => true,
  hasSkillRuntime = false, hasMemoryRuntime = false) {
  const allow = leadToolAllowList()
  if (hasSkillRuntime) allow.push('skill')
  if (hasMemoryRuntime) allow.push(...memoryWrites)
  // Install on the preset-selection event before RC1 resolves the first turn's tools.
  const install = () => agent.ctx.tools.restrict({ allow })
  try { return install() } catch { /* 首方工具可能仍在加载。 */ }
  return retry()

  async function retry() {
    for (let attempt = 0; attempt < 2; attempt++) {
      await setTimeout(50)
      if (!isCurrent()) return
      try { return install() }
      catch (error) {
        if (attempt === 0) continue
        warn(`orchestrator: Lead tool policy degraded to routing only: ${String(error)}`)
        return agent.ctx.tools.restrict({ allow: [] })
      }
    }
  }
}
