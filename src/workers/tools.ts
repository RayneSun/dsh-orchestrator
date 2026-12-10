import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { createSystemMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { joinContextSections } from '@deepseek-ai/dsh-system-prompt'
import {
  TASK_COMPLETED_TOOL_PARAMETERS, TASK_FAILED_TOOL_PARAMETERS,
  TASK_RUNNING_TOOL_PARAMETERS, TASK_TODO_TOOL_PARAMETERS,
} from '../tool-parameters.ts'
import type { TaskReportStatus } from '../types.ts'
import { statusConcludesTurn } from '../state-machine.ts'
import { toJson } from '../json.ts'
import type { WorkerExecutions, WorkerExecution } from './execution.ts'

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
    guidance: '请在提交前准备完成所有结果、展示和制品。子智能体或后台任务完成后仍由当前 Worker 提交，Lead 据此交付给用户。',
  },
  {
    name: 'task_failed',
    status: 'failed',
    parameters: TASK_FAILED_TOOL_PARAMETERS,
    description: '提交当前任务的失败原因并结束本轮。',
    guidance: '任务目标未完成时上报并说明实际阻碍。调查已获得所需结论时应提交成功。',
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

function retireGuidance(session: WorkerAgent['session'], turn: number, step: number, current: string): void {
  for (const seq of [...session.surface.nodes]) {
    const event = session.eventAt(seq)
    if (event?.type !== 'user/message') continue
    const source = event.data.source as { kind: string } & ContextFormed
    if (source.kind !== 'runtime-context' || source.form !== 'snapshot') continue
    const guidance = source.sections.find(section => section.name === guidanceContext)
    if (!guidance || guidance.text === current) continue
    const sections = source.sections.filter(section => section.name !== guidanceContext)
    const intent = { surfaceOp: { op: 'replace' as const, startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] }
    if (sections.length === 0) {
      session.append('system/message', { turn, step, message: createSystemMessage('') }, intent)
    } else {
      session.append('user/message', {
        ...event.data,
        source: { ...source, sections } as typeof event.data.source,
        content: [{ type: 'text', text: joinContextSections(sections) }],
      }, intent)
    }
  }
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
    keep(agent.ctx.tools.register(defineTool({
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
    }), { when }))
  }
  if (taskTodo) keep(agent.ctx.tools.register(defineTool({
    name: todoTool.name,
    description: todoTool.description,
    parameters: TASK_TODO_TOOL_PARAMETERS,
    output: sharedJsonOutput,
    execute: async (args: unknown, exec: ToolRunContext) => toJson(await todo(args, requireExecution(exec), exec)),
  }), { when }))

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
      const visible = new Set(agent.ctx.tools.schemas(agent, toolSet).map(tool => tool.name))
      const lines = guidedTools.filter(tool => visible.has(tool.name)).map(tool => `- \`${tool.name}\`：${tool.guidance}`)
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
    if (changed) retireGuidance(agent.session, turn, step, current)
    previousGuidance = current
    const hadManagedTools = agent.session.requestHeader()?.tools?.some(tool => managedToolNames.has(tool.name)) ?? false
    if (!changed && hadManagedTools === when()) return decision
    return { ...decision, startsRequestSeries: true }
  }))
}
