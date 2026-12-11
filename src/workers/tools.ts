import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  TASK_COMPLETED_TOOL_PARAMETERS, TASK_FAILED_TOOL_PARAMETERS,
  TASK_RUNNING_TOOL_PARAMETERS, TASK_TODO_TOOL_PARAMETERS,
} from '../tool-parameters.ts'
import type { TaskReportStatus } from '../types.ts'
import { statusConcludesTurn } from '../state-machine.ts'
import { toJson } from '../json.ts'
import type { WorkerExecutions, WorkerExecution } from './execution.ts'
import { retireRuntimeGuidance } from './runtime-guidance.ts'

export const sharedJsonOutput = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
}

const reports = [
  {
    name: 'task_running',
    status: 'running',
    parameters: TASK_RUNNING_TOOL_PARAMETERS,
    description: '更新当前任务的看板进展。',
    guidance: '受管派发开始时上报一次，之后在关键步骤更新看板进展。等待用户答复时仍可更新进展。',
  },
  {
    name: 'task_completed',
    status: 'completed',
    parameters: TASK_COMPLETED_TOOL_PARAMETERS,
    description: '提交当前任务的成功结果并结束本轮。',
    guidance: '目标达成后，由当前 Worker 调用本工具提交终态，普通回复无法结算派发。提交前准备好结果和制品，result 写正文，artifacts 填制品路径。需要交付展示卡片时，将返回的 uiRef 填入同名字段。结算成功即结束本轮，由 Lead 交付。',
  },
  {
    name: 'task_failed',
    status: 'failed',
    parameters: TASK_FAILED_TOOL_PARAMETERS,
    description: '提交当前任务的失败原因并结束本轮。',
    guidance: '确定任务无法完成时，调用本工具提交失败终态并说明实际阻碍。调查已获得所需结论时应提交成功。',
  },
] as const
const todoTool = {
  name: 'task_todo',
  description: '创建或更新用户待办和日程，返回最新 todos。',
  guidance: '创建或更新需要用户本人推进的待办和日程。修改时使用返回的 ID。提醒时间供界面展示，到点执行使用会话原生日程。',
}
const managedToolNames = new Set<string>([...reports.map(tool => tool.name), todoTool.name])
const guidanceContext = 'orchestrator:managed-worker-tools'
type WorkerAgent = NonNullable<ToolRunContext['agent']>

const workerReportTools = new WeakSet<ToolDefinition>()
export function isWorkerReportTool(tool: ToolDefinition | undefined): boolean {
  return tool !== undefined && workerReportTools.has(tool)
}

export function registerWorkerTools(
  agent: WorkerAgent,
  executions: WorkerExecutions,
  report: (status: TaskReportStatus, args: unknown, execution: WorkerExecution, exec: ToolRunContext) => Promise<{ status: string }>,
  todo: (args: unknown, execution: WorkerExecution, exec: ToolRunContext) => Promise<unknown>,
  keep: (dispose: () => unknown) => void,
  taskTodo: boolean,
): void {
  const when = () => Boolean(executions.active()?.origin.taskId)
  const requireExecution = (exec: ToolRunContext) => {
    if (exec.agent !== agent) throw new Error('Worker 工具调用的会话不匹配')
    return executions.fromTool(exec)
  }

  for (const tool of reports) {
    const definition = defineTool({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      output: sharedJsonOutput,
      execute: async (args: unknown, exec: ToolRunContext) => {
        const execution = requireExecution(exec)
        const result = await report(tool.status, args, execution, exec)
        if (statusConcludesTurn(result.status)) exec.concludeTurn()
        return toJson(result)
      },
    })
    workerReportTools.add(definition)
    keep(agent.ctx.tools.register(definition, { when }))
  }
  if (taskTodo) {
    const definition = defineTool({
      name: todoTool.name,
      description: todoTool.description,
      parameters: TASK_TODO_TOOL_PARAMETERS,
      output: sharedJsonOutput,
      execute: async (args: unknown, exec: ToolRunContext) => toJson(await todo(args, requireExecution(exec), exec)),
    })
    workerReportTools.add(definition)
    keep(agent.ctx.tools.register(definition, { when }))
  }

  const guidanceByTurn = new WeakMap<AbortSignal, string>()
  const guidedTools = taskTodo ? [...reports, todoTool] : reports
  keep(agent.ctx.systemPrompt.context({
    name: guidanceContext,
    order: 600,
    required: true,
    interpolate: false,
    text: ({ signal, toolSet }) => {
      if (!when()) return ''
      if (!toolSet) return signal ? guidanceByTurn.get(signal) ?? '' : ''
      const lines = guidedTools.filter(({ name }) => isWorkerReportTool(agent.ctx.tools.get(name, agent, toolSet)))
        .map(tool => `- \`${tool.name}\`：${tool.guidance}`)
      const text = lines.length ? `# 任务工具\n\n${lines.join('\n')}` : ''
      if (signal) guidanceByTurn.set(signal, text)
      return text
    },
  }))

  let previousGuidance: string | undefined
  keep(agent.ctx.on('agent/pre-step', async ({ agent: owner, turn, step, signal }, next) => {
    const decision = await next()
    if (owner !== agent || decision.kind !== 'enter') return decision
    const current = when() ? guidanceByTurn.get(signal) ?? '' : ''
    const changed = previousGuidance !== current
    // RC1's required runtime context survives complete personas and is retained in history.
    // Retire only this plugin's obsolete section before admitting the next request.
    if (changed) retireRuntimeGuidance(agent.session, turn, step, guidanceContext, current)
    previousGuidance = current
    const hadManagedTools = agent.session.requestHeader()?.tools?.some(tool => managedToolNames.has(tool.name)) ?? false
    if (!changed && hadManagedTools === when()) return decision
    return { ...decision, startsRequestSeries: true }
  }))
}
