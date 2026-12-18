import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { InteractionCore } from '../interaction.ts'
import type { acquireStandardScope } from './standard-capabilities.ts'

export type SkillLookup = { scope?: ScopeKey; cwd?: string; signal?: AbortSignal }
export type Skill = Omit<InteractionCore['genui'], 'source' | 'content'> & { source: string; provider: string }
export type SkillBody = Skill & { content: string; resourceBase?: unknown }
type Snapshot = { skills: readonly Skill[]; complete: boolean }
export interface SkillRegistry {
  snapshot(options?: SkillLookup): Promise<Snapshot>
  get(name: string, options?: SkillLookup): Promise<SkillBody | undefined>
}

export function filteredModuleSkills(hostSkills: () => SkillRegistry | undefined,
  names: (options?: SkillLookup) => ReadonlySet<string>, acquireStandard: () => ReturnType<typeof acquireStandardScope>,
  builtins: () => readonly SkillBody[] = () => [], evolved?: SkillRegistry) {
  async function snapshot(options?: SkillLookup): Promise<Snapshot> {
    const registry = names(options).size ? hostSkills() : undefined
    const available = await registry?.snapshot(options)
    const present = new Set([...builtins(), ...(available?.skills ?? [])].map(skill => skill.name))
    const missing = registry && [...names(options)].some(name => !present.has(name))
    await using standard = missing ? await acquireStandard() : undefined
    const extra = standard ? await registry?.snapshot({ ...options, scope: standard.key }) : undefined
    const learned = await evolved?.snapshot(options)
    const selected = new Map<string, Skill>(builtins().map(skill => [skill.name, skill]))
    const allowed = names(options)
    for (const skill of [...(available?.skills ?? []), ...(extra?.skills ?? [])]) {
      if (allowed.has(skill.name) && !selected.has(skill.name)) selected.set(skill.name, skill)
    }
    for (const skill of learned?.skills ?? []) if (!selected.has(skill.name)) selected.set(skill.name, skill)
    return { skills: [...selected.values()], complete: (available?.complete ?? true) && (extra?.complete ?? true) && (learned?.complete ?? true) }
  }
  return {
    snapshot,
    async list(options?: SkillLookup) { return (await snapshot(options)).skills },
    async get(name: string, options?: SkillLookup) {
      const builtin = builtins().find(skill => skill.name === name)
      if (builtin) return builtin
      const registry = names(options).has(name) ? hostSkills() : undefined
      if (registry) {
        const skill = await registry.get(name, options)
        if (names(options).has(name) && skill?.name === name) return skill
        await using standard = await acquireStandard()
        const extra = standard && await registry.get(name, { ...options, scope: standard.key })
        if (names(options).has(name) && extra?.name === name) return extra
      }
      return evolved?.get(name, options)
    },
  }
}
