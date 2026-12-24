import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { MEMORY_SKILL_DIRECTORY } from '../messages.ts'
import { maintenanceScheduleId } from '../native-schedules.ts'
import { memoryContext } from './context.ts'
import { WeeklyMaintenance } from '../weekly-maintenance.ts'
import { parseEntry } from './frontmatter.ts'
import { installMemoryHistory } from './history.ts'
import { prepareMemoryRoot } from './migration.ts'
import { isMemoryWrite, legacyMemoryPackage, memoryContextName, memoryReadToolName, memorySkillName, memoryWrites } from './names.ts'
import { registerStandardMemory } from './standard.ts'
import { HippocampusSkills } from './skills.ts'
import { MemoryStore } from './store.ts'
import { createMemoryReadTool } from './tools.ts'
import type { SkillRegistry } from '../workers/skills.ts'
import { LEAD_PRESET, WORKER_PRESET } from '../workers/catalog.ts'

type Profile = { dir: string; startedBundles: readonly string[] }
type MemoryRole = 'lead' | 'worker' | 'standard' | 'daydream'
type SandboxPolicy = {
  registerWritableRoot(session: Agent['session'], directory: string): () => void
  overrideOf(session: Agent['session']): string | undefined
}
type Keep = (dispose: () => unknown) => void

export const daydreamTools = new Set([memoryReadToolName, ...memoryWrites, 'read', 'glob', 'grep', 'skill'])

function loadSkill(): NonNullable<Awaited<ReturnType<SkillRegistry['get']>>> {
  const path = fileURLToPath(MEMORY_SKILL_DIRECTORY)
  const entry = parseEntry(readFileSync(new URL('SKILL.md', MEMORY_SKILL_DIRECTORY), 'utf8'))
  if (!entry?.body || entry.metadata.name !== memorySkillName) throw new Error('无效的 hippocampus-memory Skill。')
  return {
    ...entry.metadata, content: entry.body, source: 'runtime', provider: '@cmjt/dsh-orchestrator',
    resourceBase: { kind: 'directory', path }, invocation: { modelInvocable: true, userInvocable: true },
  }
}

function insideDirectory(root: string, path: string): boolean {
  const entry = relative(root, path)
  return entry !== '' && entry !== '..' && !entry.startsWith(`..${sep}`) && !isAbsolute(entry)
}

/** Lead's native writes must stay inside the granted directory, including through links. */
export function isPathInWritableDirectory(root: string, value: unknown): boolean {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) return false
  if (resolve(value) !== value || !insideDirectory(root, value)) return false
  try {
    if (realpathSync.native(root) !== root) return false
    for (let current = value; current !== root; current = dirname(current)) {
      try {
        lstatSync(current)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
        continue
      }
      const physical = realpathSync.native(current)
      return insideDirectory(root, physical) || (current !== value && physical === root)
    }
    return true
  } catch { return false }
}

export class MemoryRuntime {
  static create(host: Context, enabled: () => boolean, directory?: string) {
    const profile = host.get('profileContext') as Profile | undefined
    return profile && new MemoryRuntime(host, profile, enabled, directory)
  }

  private store?: MemoryStore
  private initializing?: Promise<void>
  private readonly skill = loadSkill()
  readonly evolvedSkills = new HippocampusSkills(() => this.activeStore()?.root)
  private readonly changes = new Set<() => void>()
  private readonly readTool = createMemoryReadTool(() => this.activeStore())
  private readonly daydream: WeeklyMaintenance

  private constructor(private readonly host: Context, private readonly profile: Profile,
    private readonly enabled: () => boolean, private readonly directory?: string) {
    this.daydream = new WeeklyMaintenance(host, profile.dir, 'daydream', () => this.available())
  }

  private activeStore() { return this.enabled() ? this.store : undefined }

  available() { return !!this.activeStore() }

  isDaydreamWorkspace(session: Agent['session'] | undefined): boolean {
    return this.isDaydreamPath(session?.header.cwd)
  }

  skills() { return this.available() ? [this.skill] : [] }

  private historyRoot(): string {
    if (this.store) return this.store.root
    const configured = this.directory?.trim()
    const path = configured?.startsWith('~/') ? resolve(homedir(), configured.slice(2))
      : configured || join(this.profile.dir, 'data', 'dsh-orchestrator', 'hippocampus')
    try { return realpathSync.native(path) } catch { return path }
  }

  async start(): Promise<void> {
    if (this.profile.startedBundles.includes(legacyMemoryPackage)) {
      this.host.logger.warn('Orchestrator: disable the standalone Hippocampus bundle to activate built-in memory.')
      return
    }
    const refresh = async () => {
      if (this.enabled() && !this.store) {
        this.initializing ??= prepareMemoryRoot(this.profile.dir, this.directory).then(root => {
          this.store = new MemoryStore(root)
        }).catch(error => this.host.logger.warn(`Orchestrator: memory directory unavailable: ${String(error)}`))
          .finally(() => { this.initializing = undefined })
        await this.initializing
      }
      for (const update of this.changes) update()
      await this.daydream.refresh()
    }
    await refresh()
    this.host.effect(() => this.host.on('loader/volatile-update', paths => {
      if (paths.some(([key]) => key === 'memoryEnabled')) return refresh()
    }), 'orchestrator: memory setting')
    this.host.effect(() => registerStandardMemory(this.host, this), 'orchestrator: Standard memory')
    this.host.effect(() => installMemoryHistory(this.host, agent => {
      if (!this.available()) return undefined
      const preset = this.host.agentPresets.composedPreset(agent.ctx)
      if (preset === LEAD_PRESET && this.isDaydreamWorkspace(agent.session)) return 'daydream'
      if (preset === LEAD_PRESET || preset === WORKER_PRESET || preset === 'standard') return preset
    }, () => this.historyRoot()), 'orchestrator: memory context history')
  }

  isDaydreamPath(cwd?: string) { return cwd === this.daydream.workspace }

  get daydreamSessionId() { return this.daydream.sessionId }

  startDaydream() { this.daydream.start() }

  private bind(activate: (store: MemoryStore) => () => unknown, keep: Keep) {
    let release: (() => unknown) | undefined
    const update = () => {
      const store = this.activeStore()
      if (store) release ??= activate(store)
      else if (release) {
        const dispose = release
        release = undefined
        dispose()
      }
    }
    this.changes.add(update)
    keep(() => { this.changes.delete(update); return release?.() })
    update()
  }

  mount(scope: Context, role: MemoryRole, keep: Keep, agent?: Agent) {
    const daydreamBackup = agent && role === 'daydream' ? this.mountDaydream(agent, keep) : undefined
    keep(scope.systemPrompt.context({
      name: memoryContextName, order: 90, required: true, interpolate: false,
      text: ({ scope: key, signal }) => {
        const store = this.activeStore()
        if (!store || !key || !scope.tools.get('skill', key) || !scope.tools.get(memoryReadToolName, key)) return ''
        try {
          const context = memoryContext(store, signal)
          const backupRoot = daydreamBackup?.()
          return backupRoot ? `${context}\n\n## 本次回滚目录\n\n${backupRoot}` : context
        }
        catch (error) {
          if (signal?.aborted) return ''
          this.host.logger.warn(`Orchestrator: could not assemble memory context: ${String(error)}`)
          return '长期记忆暂时无法读取。'
        }
      },
    }))
    this.bind(store => {
      const disposers = [scope.tools.register(this.readTool)]
      if (role === 'standard') {
        const registry = scope.get('skills') as { register(skill: ReturnType<typeof loadSkill>): () => void }
        disposers.push(registry.register(this.skill))
        disposers.push(this.evolvedSkills.register(scope, store.root))
      }
      return () => { for (const dispose of disposers.reverse()) dispose() }
    }, keep)
    if (!agent) return
    this.grant(agent, keep)
    if (role !== 'lead') return
    keep(scope.tools.guard(exec => {
      if (exec.agent !== agent || !isMemoryWrite(exec.name)) return
      const root = this.activeStore()?.root
      const file = (exec.arguments as { file_path?: unknown } | undefined)?.file_path
      if (this.sandbox()?.overrideOf(agent.session) === 'read-only') return '当前会话为只读'
      return root && isPathInWritableDirectory(root, file) ? undefined : '主控只可写入长期记忆目录内的文件'
    }))
  }

  private mountDaydream(agent: Agent, keep: Keep): () => string | undefined {
    const backupDirectory = join(this.daydream.workspace, '.tmp', 'memory-maintenance', agent.session.id)
    const backupFor = (turn: number) => join(backupDirectory, `turn-${turn}`)
    let admittedTurn: number | undefined
    keep(agent.ctx.on('agent/pre-step', async ({ agent: owner, turn, step, signal }, next) => {
      const decision = await next()
      if (owner !== agent || decision.kind !== 'enter') return decision
      if (!this.available() || agent.session.header.cwd !== this.daydream.workspace) return { kind: 'reject' }
      if (step === 1) {
        admittedTurn = undefined
        const id = maintenanceScheduleId(decision.messages)
        if (!id || !await this.daydream.admits(id, agent.session.id)) return { kind: 'reject' }
        try { await mkdir(backupFor(turn), { recursive: true, mode: 0o700 }) }
        catch (error) {
          this.host.logger.warn(`Orchestrator: 白日梦无法创建回滚目录：${String(error)}`)
          return { kind: 'reject' }
        }
        signal.throwIfAborted()
        admittedTurn = turn
      }
      return admittedTurn === turn ? decision : { kind: 'reject' }
    }))
    keep(agent.ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'turn/end' && event.data.turn === admittedTurn) admittedTurn = undefined
    }))
    keep(agent.ctx.tools.guard(exec => {
      if (exec.agent !== agent) return
      const store = this.activeStore()
      if (!admittedTurn || !store) return '白日梦只在已启用的原生定时任务中执行'
      if (!daydreamTools.has(exec.name)) return '这个工具不属于白日梦维护范围'
      if (!isMemoryWrite(exec.name)) return
      const file = (exec.arguments as { file_path?: unknown } | undefined)?.file_path
      return isPathInWritableDirectory(store.root, file) || isPathInWritableDirectory(backupFor(admittedTurn), file)
        ? undefined : '白日梦只可写入长期记忆目录和本轮回滚目录'
    }))
    return () => {
      const boundary = this.host.agents.turnBoundaryOf(agent.session)
      return boundary.openTurnStartSeq === null ? undefined : backupFor(boundary.lastTurn)
    }
  }

  private sandbox() { return this.host.get('sandboxPolicy') as SandboxPolicy | undefined }

  grant(agent: Agent, keep: Keep) {
    this.bind(store => {
      try {
        const policy = this.sandbox()
        if (policy) return policy.registerWritableRoot(agent.session, store.root)
        this.host.logger.warn('Orchestrator: sandboxPolicy is unavailable for the memory directory.')
      } catch (error) {
        this.host.logger.warn(`Orchestrator: cannot grant memory directory: ${String(error)}`)
      }
      return () => {}
    }, keep)
  }
}
