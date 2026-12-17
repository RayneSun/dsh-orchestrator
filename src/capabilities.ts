import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import type { ModuleRole } from './workers/modules.ts'

type PluginRow = PresetDefinition['plugins'][number]
type Capability = { plugin: PluginRow; tools: readonly string[] }

const web: Capability = { plugin: { id: 'tool-web', name: '@deepseek-ai/dsh-tool-web', config: { fetch: true, searchTimeoutMs: 60_000 } }, tools: ['web_search', 'web_fetch'] }
const search: Capability = { plugin: { id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } }, tools: ['glob', 'grep'] }

export function presetSkillScope(role: ModuleRole): PluginRow {
  return {
    id: `${role}-skill-scope`, name: 'cordis:group', group: true, isolate: { skills: true },
    config: [
      { id: `${role}-runtime`, name: '@cmjt/dsh-orchestrator/worker-runtime', config: { role } },
      { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
    ],
  }
}

/** Lead 挂载与继承 allow 的唯一工具定义。 */
export const leadCapabilities: readonly Capability[] = [
  web,
  search,
  { plugin: { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { read: true, readImage: true, write: false, edit: false, applyPatch: false } }, tools: ['read', 'read_image'] },
  { plugin: { id: 'tool-present', name: '@deepseek-ai/dsh-tool-present' }, tools: ['present'] },
]

/** 通用预设的挂载行与默认工具名单同源。 */
export function commonWorkerCapabilities(): Capability[] {
  return [
    { plugin: { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: process.platform === 'win32' }, tools: ['bash'] },
    { plugin: { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: process.platform !== 'win32' }, tools: ['pwsh'] },
    { plugin: { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' }, tools: ['read', 'read_image', 'write', 'edit', 'apply_patch'] },
    search,
    { plugin: { id: 'tool-jobs', name: '@deepseek-ai/dsh-tool-jobs' }, tools: ['job_list', 'job_output', 'job_kill'] },
    { plugin: { id: 'tool-goal', name: '@deepseek-ai/dsh-tool-goal' }, tools: ['get_goal', 'create_goal', 'update_goal'] },
    { plugin: { id: 'tool-schedule', name: '@deepseek-ai/dsh-tool-schedule' }, tools: ['schedule_list', 'schedule_view', 'schedule_create', 'schedule_edit'] },
    { plugin: { id: 'tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: true } }, tools: ['todo_write'] },
    web,
    { plugin: { id: 'present', name: '@deepseek-ai/dsh-tool-present' }, tools: ['present'] },
    { plugin: { id: 'tool-plugin-manager', name: '@deepseek-ai/dsh-plugin-manager/tools' }, tools: ['plugin_manager'] },
    {
      plugin: {
        id: 'delegation', name: 'cordis:group', group: true, isolate: { workflowEngine: true },
        config: [
          { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control' },
          { id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'spawn', toolName: 'subagent', modelSelectionSettings: true } },
          { id: 'tool-subagent-fork', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'fork', toolName: 'subagent_fork' } },
        ],
      },
      tools: ['subagent', 'subagent_fork', 'list_subagent_models', 'list_agents', 'interrupt_agent', 'send_message'],
    },
    { plugin: presetSkillScope('worker'), tools: ['skill'] },
  ]
}

export const commonWorkerCoreTools = ['request_user_input', 'create_ui'] as const

export const commonWorkerToolNames = [
  ...commonWorkerCapabilities().filter(({ plugin }) => !plugin.disabled).flatMap(({ tools }) => tools),
  ...commonWorkerCoreTools,
]
