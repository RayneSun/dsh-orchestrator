import { readdirSync, watch } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Skill, SkillBody, SkillLookup, SkillRegistry } from '../workers/skills.ts'
import { parseEntry } from './frontmatter.ts'
import { evolvedSkillProvider, memorySkillName } from './names.ts'
import { canonicalChild, ifPresent, readText } from './store.ts'

const reserved = new Set([memorySkillName, 'genui'])
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
type Candidate = Skill & { path: string; rank: number; locator: string }
type ProviderControl = { signal: AbortSignal; invalidate(): void }
type NativeSkills = {
  registerProvider(create: (control: ProviderControl) => {
    name: string
    list(options: SkillLookup): Promise<readonly Candidate[]>
    get(candidate: Candidate, options: SkillLookup): Promise<SkillBody | undefined>
  }): () => void
}

export class HippocampusSkills implements SkillRegistry {
  constructor(private readonly root: () => string | undefined) {}

  private load(name: string, includeBody: boolean) {
    const root = this.root()
    if (!root || !skillName.test(name) || reserved.has(name)) return
    const path = join(root, 'skills', name, 'SKILL.md')
    const bytes = includeBody ? 64 * 1024 + 1 : 4096
    const entry = ifPresent(() => parseEntry(readText(path, Buffer.alloc(bytes), !includeBody) ?? ''), true)
    if (!entry || entry.metadata.name !== name) return
    return {
      summary: {
        ...entry.metadata, path, provider: evolvedSkillProvider, source: 'custom',
        resourceBase: { kind: 'directory' as const, path: dirname(path) },
        invocation: { modelInvocable: true, userInvocable: true },
      },
      content: entry.body,
    }
  }

  private candidates(signal?: AbortSignal): Candidate[] {
    const root = this.root()
    if (!root) return []
    const directory = join(root, 'skills')
    const entries = ifPresent(() => canonicalChild(directory) ? readdirSync(directory, { withFileTypes: true }) : [], true) ?? []
    return entries.sort((a, b) => a.name.localeCompare(b.name, 'en')).flatMap(entry => {
      signal?.throwIfAborted()
      const candidate = entry.isDirectory() && this.load(entry.name, false)
      return candidate ? [{ ...candidate.summary, rank: 300, locator: entry.name }] : []
    })
  }

  async snapshot(options?: SkillLookup) {
    const skills = this.candidates(options?.signal).map(({ rank: _rank, locator: _locator, ...summary }) => summary)
    return { skills, complete: true }
  }

  async get(name: string, options?: SkillLookup) {
    options?.signal?.throwIfAborted()
    const skill = this.load(name, true)
    return skill && { ...skill.summary, content: skill.content }
  }

  register(scope: Context, root: string) {
    const registry = scope.get('skills') as NativeSkills
    return registry.registerProvider(control => {
      try {
        const watcher = watch(join(root, 'skills'), { recursive: true, persistent: false }, () => control.invalidate())
        watcher.on('error', () => { watcher.close(); control.invalidate() })
        control.signal.addEventListener('abort', () => watcher.close(), { once: true })
      } catch (error) {
        scope.logger.warn(`Orchestrator: could not watch Hippocampus skills: ${String(error)}`)
      }
      return {
        name: evolvedSkillProvider,
        list: async options => this.candidates(options.signal),
        get: (candidate, options) => this.get(candidate.locator, options),
      }
    })
  }
}
