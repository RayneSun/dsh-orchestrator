import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { InteractionCore } from '../interaction.ts'
import type { acquireStandardScope } from './standard-capabilities.ts'

type Lookup = { scope?: ScopeKey; cwd?: string; signal?: AbortSignal }
type Skill = Omit<InteractionCore['genui'], 'source' | 'content'> & { source: string; provider: string }
type SkillBody = Skill & { content: string; resourceBase?: unknown }
type Snapshot = { skills: readonly Skill[]; complete: boolean }
export interface SkillRegistry {
  snapshot(options?: Lookup): Promise<Snapshot>
  get(name: string, options?: Lookup): Promise<SkillBody | undefined>
}

export function filteredModuleSkills(hostSkills: () => SkillRegistry | undefined,
  names: () => ReadonlySet<string>, acquireStandard: () => ReturnType<typeof acquireStandardScope>, builtin?: SkillBody) {
  const builtins = builtin ? [builtin] : []
  async function snapshot(options?: Lookup): Promise<Snapshot> {
    const registry = names().size ? hostSkills() : undefined
    if (!registry) return { skills: builtins, complete: true }
    const available = await registry.snapshot(options)
    const skills = new Map(available.skills.map(skill => [skill.name, skill]))
    const missing = [...names()].some(name => name !== builtin?.name && !skills.has(name))
    await using standard = missing ? await acquireStandard() : undefined
    const extra = standard ? await registry.snapshot({ ...options, scope: standard.key }) : undefined
    for (const skill of extra?.skills ?? []) if (!skills.has(skill.name)) skills.set(skill.name, skill)
    const allowed = names()
    return {
      skills: [...builtins, ...[...skills.values()].filter(skill => skill.name !== builtin?.name && allowed.has(skill.name))],
      complete: available.complete && (extra?.complete ?? true),
    }
  }
  return {
    snapshot,
    async list(options?: Lookup) { return (await snapshot(options)).skills },
    async get(name: string, options?: Lookup) {
      if (builtin && name === builtin.name) return builtin
      if (!names().has(name)) return undefined
      const registry = hostSkills()
      if (!registry) return undefined
      const skill = await registry.get(name, options)
      if (!names().has(name)) return undefined
      if (skill?.name === name) return skill
      await using standard = await acquireStandard()
      const extra = standard && await registry.get(name, { ...options, scope: standard.key })
      return names().has(name) && extra?.name === name ? extra : undefined
    },
  }
}
