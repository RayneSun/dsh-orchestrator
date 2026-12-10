import { z } from 'zod'
import { workerTypePattern } from './catalog.ts'
import { workerForbiddenPatterns, workerQuestionPatterns } from '../worker-policy.ts'

const reservedToolPrefixes = ['task', ...workerForbiddenPatterns, ...workerQuestionPatterns]
export const capabilityToolName = new RegExp(`^(?!(?:${reservedToolPrefixes.join('|')})(?:_|$))(?!run_code$)[a-zA-Z0-9_-]+$`)
export const capabilitySkillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const moduleSchema = z.object({
  id: z.string().regex(workerTypePattern, '模块 ID 须以小写字母开头，只能包含小写字母、数字和连字符'),
  description: z.string().trim().default(''),
  enabled: z.boolean().default(false),
  tools: z.array(z.string().regex(capabilityToolName, '工具名称无效或由编排控制')).default([]),
  skills: z.array(z.string().regex(capabilitySkillName)).default([]),
})

export const workerModulesSchema = z.array(moduleSchema).superRefine((modules, ctx) => {
  const ids = new Set<string>()
  for (const [index, module] of modules.entries()) {
    if (ids.has(module.id)) ctx.addIssue({ code: 'custom', path: [index, 'id'], message: `模块 ID 重复：${module.id}` })
    ids.add(module.id)
  }
})

export type WorkerModule = Readonly<Omit<z.infer<typeof moduleSchema>, 'tools' | 'skills'>> & {
  readonly tools: readonly string[]
  readonly skills: readonly string[]
}
export type WorkerModules = Readonly<Record<string, Omit<WorkerModule, 'id'>>>
