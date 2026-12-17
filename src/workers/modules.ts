import { parseDocument, stringify } from 'yaml'
import { z } from 'zod'
import { workerForbiddenPatterns, workerQuestionPatterns } from '../worker-policy.ts'

export const moduleRoles = ['lead', 'worker'] as const
export type ModuleRole = typeof moduleRoles[number]
export const capabilityModulesKey = 'capabilityModules'
const corePackage = '@cmjt/dsh-interaction-core'

const reservedToolPrefixes = ['task', ...workerForbiddenPatterns, ...workerQuestionPatterns]
export const capabilityToolName = new RegExp(`^(?!(?:${reservedToolPrefixes.join('|')})(?:_|$))(?!run_code$)[a-zA-Z0-9_-]+$`)
export const capabilitySkillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const pluginName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/

const targetSchema = z.strictObject({
  tools: z.array(z.string().regex(capabilityToolName, '工具名称无效或由编排控制')).default([]),
  skills: z.array(z.string().regex(capabilitySkillName, 'Skill 名称无效')).default([]),
  context: z.string().default(''),
})

export const capabilityModuleSchema = z.strictObject({
  schemaVersion: z.literal(1),
  name: z.string().regex(pluginName, '模块名称须使用插件名格式，如 ppt-workflow 或 @cmjt/ppt-workflow'),
  description: z.string().default(''),
  targets: z.strictObject({ lead: targetSchema.optional(), worker: targetSchema.optional() })
    .refine(targets => targets.lead || targets.worker, '请至少配置 Lead 或 Worker'),
})

export type CapabilityModule = z.infer<typeof capabilityModuleSchema>
export type ModuleTarget = z.infer<typeof targetSchema>
type ModuleSettings = { enabled: readonly ModuleRole[]; source?: 'bundle' }
export type ModuleDocument = ModuleSettings & { yaml: string }
export type ConfiguredModule = ModuleSettings & { module: CapabilityModule }

/** 旧版通用执行配置仅用于读取已有 profile。 */
export type WorkerModules = Readonly<Record<string, {
  description: string
  enabled: boolean
  tools: readonly string[]
  skills: readonly string[]
}>>

export function parseModuleYaml(yaml: string): CapabilityModule {
  const document = parseDocument(yaml, { stringKeys: true })
  const problem = document.errors[0] ?? document.warnings[0]
  if (problem) throw new Error(`YAML 格式无效（${problem.linePos?.[0]?.line ?? 1} 行）：${problem.code}`)
  const parsed = capabilityModuleSchema.safeParse(document.toJS({ maxAliasCount: 0 }))
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0]
    throw new Error(path.length ? `${path.join('.')}：${message}` : message)
  }
  for (const role of moduleRoles) {
    const target = parsed.data.targets[role]
    if (!target) continue
    target.tools = [...new Set(target.tools)]
    target.skills = [...new Set(target.skills)]
  }
  return parsed.data
}

export function moduleYaml(module: CapabilityModule): string {
  return stringify(module, { lineWidth: 0 })
}

export function migrateModuleDocuments(documents: readonly ModuleDocument[]): ModuleDocument[] {
  const entries = documents.map(document => ({ document, module: parseModuleYaml(document.yaml) }))
  const hasScopedCore = entries.some(({ module }) => module.name === corePackage)
  return entries.flatMap(({ document, module }) => {
    if (document.source !== 'bundle' || module.name !== 'dsh-interaction-core') return [document]
    if (hasScopedCore) return []
    return [{ ...document, yaml: moduleYaml({ ...module, name: corePackage }) }]
  })
}

export function configuredModules(documents: readonly ModuleDocument[] | null | undefined, legacy: WorkerModules = {}): ConfiguredModule[] {
  if (!documents) return Object.entries(legacy).map(([name, module]) => ({
    module: {
      schemaVersion: 1, name, description: module.description,
      targets: { worker: { tools: [...module.tools], skills: [...module.skills], context: '' } },
    },
    enabled: module.enabled ? ['worker'] : [],
  }))
  const names = new Set<string>()
  return migrateModuleDocuments(documents).map(({ yaml, enabled, source }) => {
    const module = parseModuleYaml(yaml)
    if (names.has(module.name)) throw new Error(`模块名称重复：${module.name}`)
    names.add(module.name)
    if (enabled.some(role => !module.targets[role])) throw new Error(`模块 ${module.name} 缺少已启用的配套`)
    return { module, enabled, ...(source && { source }) }
  })
}

export function declaredModuleRoles(module: CapabilityModule): ModuleRole[] {
  return moduleRoles.filter(role => module.targets[role] !== undefined)
}

export function withBundleModules(saved: readonly ConfiguredModule[], bundled: readonly CapabilityModule[] = []): ConfiguredModule[] {
  const savedNames = new Set(saved.map(({ module }) => module.name))
  return [...saved, ...bundled.filter(module => !savedNames.has(module.name))
    .map(module => ({ module, enabled: declaredModuleRoles(module), source: 'bundle' as const }))]
}

export function moduleTargets(modules: readonly ConfiguredModule[], role: ModuleRole): ModuleTarget[] {
  return modules.flatMap(({ module, enabled }) => enabled.includes(role) ? [module.targets[role]!] : [])
}

export function capabilityModulesChanged(paths: readonly (readonly string[])[]): boolean {
  return paths.some(([key]) => key === capabilityModulesKey || key === 'workerModules')
}
