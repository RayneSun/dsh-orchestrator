import type { AgentPreset } from '@deepseek-ai/dsh-agent-preset-registry'
import { legacyDaydreamPreset } from '../memory/names.ts'

export const LEAD_PRESET = 'may-orchestrator-lead'
export const COMMON_WORKER = 'common'
export const WORKER_PRESET = 'may-orchestrator-worker'
export const workerTypePattern = /^[a-z][a-z0-9-]{0,63}$/

export interface WorkerDefinition {
  type: string
  preset: string
  taskTodo?: boolean
  enabled?: boolean
  description?: string
}

export interface WorkerBinding {
  type: string
  preset: string
  taskTodo?: boolean
}

const commonWorker = { type: COMMON_WORKER, preset: WORKER_PRESET, taskTodo: true, description: '文件、开发、联网、文档、可视化与定时任务' }

export function readWorkerBinding(record: { type?: string; mode?: string; preset?: string }): { type: string; preset?: string } {
  const saved = record.type ?? record.mode
  const type = !saved || saved === 'general' ? COMMON_WORKER : saved
  return { type, preset: record.preset ?? (type === COMMON_WORKER ? WORKER_PRESET : undefined) }
}

export class WorkerCatalog {
  private readonly definitions = new Map<string, WorkerDefinition>([[COMMON_WORKER, commonWorker]])

  constructor(config: readonly WorkerDefinition[] = []) {
    for (const definition of config) {
      const { type, preset } = definition
      if (!workerTypePattern.test(type) || type === 'general' || this.definitions.has(type)) {
        throw new Error(`Worker 类型无效或重复：${type}`)
      }
      if (!preset.trim() || preset === LEAD_PRESET || preset === WORKER_PRESET || preset === legacyDaydreamPreset) {
        throw new Error(`Worker ${type} 的预设无效或与内置预设冲突：${preset}`)
      }
      this.definitions.set(type, definition)
    }
  }

  private definitionFor(requested?: string, saved?: Parameters<typeof readWorkerBinding>[0]): WorkerDefinition {
    const binding = saved ? readWorkerBinding(saved) : undefined
    const type = binding?.type ?? requested ?? COMMON_WORKER
    if (requested !== undefined && requested !== type) {
      throw new Error(`不能变更已有会话的 Worker 类型：${type} → ${requested}`)
    }
    const definition = this.definitions.get(type)
    if (!definition) throw new Error(`Worker 类型不可用：${type}`)
    if (binding && binding.preset !== definition.preset) {
      throw new Error(`Worker ${type} 的预设绑定不匹配：${binding.preset ?? '缺失'} → ${definition.preset}`)
    }
    return definition
  }

  validateSavedBinding(saved: Parameters<typeof readWorkerBinding>[0]): void {
    this.definitionFor(undefined, saved)
  }

  hasPreset(preset: string | undefined): boolean {
    for (const definition of this.definitions.values()) {
      if (definition.preset === preset) return true
    }
    return false
  }

  async available(list: () => Promise<AgentPreset[]>): Promise<WorkerDefinition[]> {
    const loaded = new Map((await list()).map(preset => [preset.id, preset]))
    return [...this.definitions.values()].flatMap(definition => {
      const preset = loaded.get(definition.preset)
      if (!preset || preset.broken !== undefined || definition.enabled === false) return []
      return [{ ...definition, description: definition.description ?? preset.description ?? preset.name }]
    })
  }

  async resolve(load: (id: string) => Promise<AgentPreset>, requested?: string, saved?: Parameters<typeof readWorkerBinding>[0]): Promise<WorkerBinding> {
    const { type, preset, taskTodo, enabled } = this.definitionFor(requested, saved)
    if (enabled === false) throw new Error(`Worker 类型不可用：${type}（已停用）`)
    const loaded = await load(preset)
    if (loaded.id !== preset || loaded.broken !== undefined) {
      throw new Error(`Worker ${type} 的预设不可用：${preset}${loaded.broken ? `（${loaded.broken}）` : ''}`)
    }
    return { type, preset, taskTodo: taskTodo === true }
  }
}
