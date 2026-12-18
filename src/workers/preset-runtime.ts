import type { Context } from '@deepseek-ai/cordis'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ModuleRole } from './modules.ts'

export const name = 'orchestrator-preset-runtime'
export const inject = ['orchestrator', 'tools']

class PresetTools extends NativeToolRegistry {
  constructor(private readonly admits: (tool: ToolDefinition, scope?: ScopeKey) => boolean) {
    super('Orchestrator preset')
  }

  override get(name: string, scope?: ScopeKey): ToolDefinition | undefined {
    const tool = super.get(name, scope)
    return tool && this.admits(tool, scope) ? tool : undefined
  }

  override getAll(scope?: ScopeKey): readonly ToolDefinition[] {
    return super.getAll(scope).filter(tool => this.admits(tool, scope))
  }
}

export function apply(ctx: Context, config: { role?: ModuleRole } = {}) {
  const role = config.role ?? 'worker'
  ctx.provide('skills', role === 'worker' ? ctx.orchestrator.workerSkills() : ctx.orchestrator.leadSkills())
  ctx.tools.setRoot(new PresetTools((tool, scope) => ctx.orchestrator.admitsPresetTool(role, tool, scope)))
}
