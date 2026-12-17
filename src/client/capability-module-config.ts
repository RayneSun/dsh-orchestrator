import {
  capabilityModuleSchema, configuredModules, migrateModuleDocuments, moduleRoles, moduleYaml,
  type CapabilityModule, type ConfiguredModule, type ModuleDocument, type ModuleRole, type WorkerModules,
} from '../workers/modules.ts'

type TargetDraft = { tools: string; skills: string; context: string }
export type ModuleDraft = {
  name: string
  description: string
  targets: Partial<Record<ModuleRole, TargetDraft>>
  enabled: readonly ModuleRole[]
  source?: ModuleDocument['source']
}

export type ModuleConfig = { capabilityModules?: ModuleDocument[] | null; workerModules?: WorkerModules }
export type ModuleEdit = { previous?: ConfiguredModule; next: ConfiguredModule; fromBundleDefault?: boolean }
  | { previous: ConfiguredModule; next?: undefined; fromBundleDefault?: never }

export const names = (input: string) => [...new Set(input.split(/[\s,，]+/u).filter(Boolean))]

export function moduleDraft({ module, enabled, source }: ConfiguredModule): ModuleDraft {
  const targets: ModuleDraft['targets'] = {}
  for (const role of moduleRoles) {
    const target = module.targets[role]
    if (target) targets[role] = { ...target, tools: target.tools.join('\n'), skills: target.skills.join('\n') }
  }
  return { name: module.name, description: module.description, targets, enabled, source }
}

export function parseModuleDraft(draft: ModuleDraft): ConfiguredModule {
  const targets: CapabilityModule['targets'] = {}
  for (const role of moduleRoles) {
    const target = draft.targets[role]
    if (target) targets[role] = { ...target, tools: names(target.tools), skills: names(target.skills) }
  }
  const result = capabilityModuleSchema.safeParse({ schemaVersion: 1, name: draft.name.trim(), description: draft.description, targets })
  if (!result.success) throw new Error(result.error.issues[0].message)
  return { module: result.data, enabled: draft.enabled, ...(draft.source && { source: draft.source }) }
}

const moduleDocument = ({ module, enabled, source }: ConfiguredModule): ModuleDocument =>
  ({ yaml: moduleYaml(module), enabled, ...(source && { source }) })

export function applyModuleEdit(config: ModuleConfig | undefined, { previous, next, fromBundleDefault }: ModuleEdit): ModuleDocument[] {
  const modules = configuredModules(config?.capabilityModules, config?.workerModules)
  const index = modules.findIndex(({ module }) => module.name === previous?.module.name)
  if (fromBundleDefault ? index >= 0 : previous && JSON.stringify(modules[index]) !== JSON.stringify(previous)) {
    throw new Error('该模块已在其他地方修改或删除，请重新打开设置后再试。')
  }
  if (previous?.source && next && (next.source !== previous.source || next.module.name !== previous.module.name)) {
    throw new Error('随插件提供的模块须保留其来源和包名。')
  }
  if (next && modules.some(({ module }, row) => row !== index && module.name === next.module.name)) {
    throw new Error(`模块名称重复：${next.module.name}`)
  }
  const documents = config?.capabilityModules ? migrateModuleDocuments(config.capabilityModules) : modules.map(moduleDocument)
  if (next && index < 0) documents.push(moduleDocument(next))
  else if (next) documents[index] = previous?.source === next.source && JSON.stringify(previous?.module) === JSON.stringify(next.module)
    ? { ...documents[index], enabled: next.enabled }
    : moduleDocument(next)
  else documents.splice(index, 1)
  return documents
}

export function toolsToCheck({ next, previous }: ModuleEdit, role: ModuleRole): readonly string[] {
  if (!next?.enabled.includes(role)) return []
  const allowed = previous?.enabled.includes(role) ? previous.module.targets[role]?.tools : undefined
  const target = next.module.targets[role]
  return target?.tools.filter(tool => !allowed?.includes(tool)
    && !(role === 'lead' && tool === 'skill' && target.skills.length)) ?? []
}
