import type { Context } from '@deepseek-ai/cordis'
import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'

export const name = 'orchestrator-worker-runtime'
export const inject = ['orchestrator', 'tools']

export function apply(ctx: Context) {
  // 原生 skill 共用隔离后的目录、加载与用户调用入口。
  ctx.provide('skills', ctx.orchestrator.workerSkills())
  // restrict 跳过 Agent 自有注册，模型清单在预设的原生执行器中再按同一规则过滤。
  const native = new NativeToolExecutor(ctx)
  ctx.tools.setExecutor({
    describe: definitions => native.describe(definitions.filter(tool => ctx.orchestrator.admitsCommonWorkerTool(tool))),
    execute: input => native.execute(input),
  })
}
