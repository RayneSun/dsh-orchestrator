import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  TASK_COMPLETED_TOOL_PARAMETERS, TASK_FAILED_TOOL_PARAMETERS,
  TASK_RUNNING_TOOL_PARAMETERS, TASK_TODO_TOOL_PARAMETERS,
} from '../tool-parameters.ts'
import type { TaskReportStatus } from '../types.ts'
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
    guidance: '开工先报一次，在取得关键进展、发现重要阻碍或进入等待时补报。`header` 用 8 字以内的短标题，`progressNote` 用一句话说清实际进展。',
  },
  {
    name: 'task_completed',
    status: 'completed',
    parameters: TASK_COMPLETED_TOOL_PARAMETERS,
    description: '提交当前任务的成功结果。',
    guidance: '目标达成后，`result` 写用户关心的结论。关键文件放在 `artifacts`，使用子工作区相对路径，提交后会自动显示为文件卡。正文省略执行过程、文件路径和卡片已展示的明细。',
  },
  {
    name: 'task_failed',
    status: 'failed',
    parameters: TASK_FAILED_TOOL_PARAMETERS,
    description: '提交当前任务的失败原因。',
    guidance: '任务目标确实未达成时，说明原因和已经尝试的办法。遇到权限、配置、依赖、网络等系统阻碍，填写对应的 `reasonCode`。调查已得到明确结论时，按成功交付该结论。',
  },
] as const
const todoTool = {
  name: 'task_todo',
  description: '创建或更新用户待办和日程，返回最新 todos。',
}
export const reportSection = 'orchestrator:managed-worker-tools'
type WorkerAgent = NonNullable<ToolRunContext['agent']>

const workerReportTools = new WeakSet<ToolDefinition>()
export function isWorkerReportTool(tool: ToolDefinition | undefined): boolean {
  return tool !== undefined && workerReportTools.has(tool.origin ?? tool)
}

function renderWorkerGuidance(getTool: (name: string) => ToolDefinition | undefined, taskTodo: boolean, specialist: boolean): string {
  const available = reports.filter(({ name }) => isWorkerReportTool(getTool(name)))
  const hasTodo = taskTodo && isWorkerReportTool(getTool(todoTool.name))
  if (!available.length && !hasTodo) return ''

  const canCreateUi = Boolean(getTool('create_ui'))
  let intro = '你负责当前任务的进展和结算。子智能体和后台任务的结果由你汇总。'
  if (!specialist) {
    intro += '司南派发和用户在本会话直接交办的任务都用这套规则。闲聊和简单答复直接回复。单独更新用户待办只用 `task_todo`。独立触发的原生日程沿用原生工具。'
  }
  const terminal = available.filter(({ status }) => status !== 'running').map(({ name }) => `\`${name}\``)
  if (terminal.length) {
    const preparations = ['制品']
    if (canCreateUi) preparations.push('展示卡')
    if (hasTodo) preparations.push('待办更新')
    intro += `任务是否结算，以你成功调用 ${terminal.join(' 或 ')} 为准。先完成需要交付的${preparations.join('、')}，再单独提交终态。提交后可以继续在会话中向用户回复正文。`
  }
  const sections = ['# 任务上报', intro]
  if (available.length) {
    const lines = available.map(({ name, status, guidance }) => {
      const delivery = status === 'completed' && getTool('present')
        ? '通过 `task_completed` 交付制品时，不要再调用 `present`。' : ''
      const display = status === 'completed' && canCreateUi
        ? '需要交付展示卡时，填入 `create_ui` 返回的 `uiRef`。' : ''
      return `- \`${name}\`。${guidance}${delivery}${display}`
    })
    sections.push(`## 进度和结果\n\n${lines.join('\n')}`)
  }
  if (hasTodo) {
    const steps = getTool('todo_write') ? '自己的执行步骤用 `todo_write` 管理。' : '自己的执行步骤留在内部清单。'
    const schedule = getTool('schedule_create')
      ? '需要助理到点执行或发送消息时，使用原生日程 `schedule_create`。'
      : '需要助理到点执行或发送消息的安排属于会话原生日程。'
    sections.push(`## 用户待办和日程

- \`task_todo\` 只登记需要用户本人推进的事，例如线下办理、本人确认或参加活动。${steps}
- 新事项用 \`create\`。已有事项用 \`update\`，ID 从派发附带的清单或工具返回值里取。受托代办完成后标 \`done\`，事项作废时标 \`cancelled\`，用户已完成的事项跳过。
- 把时间、联系方式、地点、链接和附件填入对应字段。普通日程填时刻，全天事项用 \`allDay: true\` 和完整日期。提醒时间优先按用户指定填写。
- \`remindAt\` 记录用户本人的提醒时间。${schedule}同一事项按实际用途登记一次。`)
  }
  return sections.join('\n\n')
}

export function registerWorkerTools(
  agent: WorkerAgent,
  executions: WorkerExecutions,
  report: (status: TaskReportStatus, args: unknown, execution: WorkerExecution, exec: ToolRunContext) => Promise<{ status: string }>,
  todo: (args: unknown, execution: WorkerExecution, exec: ToolRunContext) => Promise<unknown>,
  keep: (dispose: () => unknown) => void,
  taskTodo: boolean,
  specialist: boolean,
): void {
  const definitions: ToolDefinition[] = []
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
      execute: async (args: unknown, exec: ToolRunContext) => toJson(await report(tool.status, args, requireExecution(exec), exec)),
    })
    definitions.push(definition)
  }
  if (taskTodo) {
    const definition = defineTool({
      name: todoTool.name,
      description: todoTool.description,
      parameters: TASK_TODO_TOOL_PARAMETERS,
      output: sharedJsonOutput,
      execute: async (args: unknown, exec: ToolRunContext) => toJson(await todo(args, requireExecution(exec), exec)),
    })
    definitions.push(definition)
  }

  const mount = (generation?: WorkerExecution) => {
    const mounted: (() => void)[] = []
    const release = () => { for (const dispose of mounted.splice(0).reverse()) dispose() }
    try {
      const registry = new AgentToolRegistry()
      for (const definition of definitions) {
        const tool: ToolDefinition = generation ? { ...definition, execute(args, exec) {
          if (executions.active() !== generation) throw new Error('任务上报工具所属的派发已结束')
          return definition.execute(args, exec)
        } } : definition
        workerReportTools.add(tool)
        registry.register(tool)
      }
      registry.set(agent, definitions.map(tool => tool.name))
      mounted.push(agent.ctx.tools.include(registry))
      const guidance = (tools: readonly ToolDefinition[]) => renderWorkerGuidance(
        name => tools.find(tool => tool.name === name), taskTodo, specialist,
      )
      mounted.push(agent.ctx.systemPrompt.section({
        name: reportSection,
        order: 600,
        interpolate: false,
        ...(specialist && { retirement: '本次司南派发的任务上报规则已撤回。' }),
        text: ({ scope, toolStep }) => {
          if (scope !== agent) return ''
          const tools = toolStep?.declarations ?? agent.ctx.tools.getAll(agent)
          return guidance(tools)
        },
      }))
      // 专用预设可保留完整人设。平台会抑制其他系统段，此时只在必需上下文呈现同一份上报说明。
      if (specialist) {
        let runtimeText = ''
        mounted.push(agent.ctx.systemPrompt.context({
          name: reportSection, order: 600, required: true, interpolate: false,
          text: ({ scope }) => scope === agent ? runtimeText : '',
        }))
        mounted.push(agent.ctx.on('system-prompt/assemble', async (_assembly, { scope, toolStep }, next) => {
          const assembly = await next()
          if (scope !== agent) return assembly
          runtimeText = assembly.sections.some(section => section.complete)
            ? guidance(toolStep?.declarations ?? agent.ctx.tools.getAll(agent)) : ''
          return { ...assembly, contexts: assembly.contexts.map(section => section.name === reportSection
            ? { ...section, text: runtimeText } : section) }
        }))
      }
    } catch (error) {
      release()
      throw error
    }
    return release
  }
  if (!specialist) {
    keep(mount())
    return
  }
  let release: (() => void) | undefined
  keep(executions.trackManagedTools(active => {
    if (active) release ??= mount(executions.active())
    else {
      release?.()
      release = undefined
    }
  }))
}
