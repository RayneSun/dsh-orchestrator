import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { NAVI_NAME } from './identity.ts'
import { LEAD_PROMPT, WORKER_PROMPT } from './messages.ts'
import { commonWorkerCapabilities, leadCapabilities, presetSkillScope } from './capabilities.ts'
import { LEAD_PRESET, WORKER_PRESET } from './workers/catalog.ts'

export { LEAD_PRESET, WORKER_PRESET } from './workers/catalog.ts'
type PluginRow = PresetDefinition['plugins'][number]

export function buildPresetDefinitions(): PresetDefinition[] {
  const basics: PluginRow[] = [
    {
      id: 'agent-instructions',
      name: '@deepseek-ai/dsh-agent-instructions',
      config: { maxBytes: 65_536 },
    },
    { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
  ]
  const compaction: PluginRow = {
    id: 'compaction',
    name: 'cordis:group',
    group: true,
    isolate: { compaction: true, toolResultPruner: true },
    config: [
      { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
      { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
      {
        id: 'tool-result-pruner',
        name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
        config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
      },
    ],
  }

  return [
    {
      id: LEAD_PRESET,
      name: NAVI_NAME,
      order: 8,
      description: '接收需求、安排子会话执行、跟进进度并汇总结果',
      plugins: [
        {
          id: 'persona',
          name: '@deepseek-ai/dsh-persona',
          config: { prefix: LEAD_PROMPT, includeRuntimeContext: false },
        },
        { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
        presetSkillScope('lead'),
        ...leadCapabilities.map(capability => capability.plugin),
        // request_user_input 由 Orchestrator 在 Agent 作用域注册。
        compaction,
      ],
    },
    {
      id: WORKER_PRESET,
      name: '通用执行',
      order: 20,
      description: '执行文件、开发、联网、日程和可视化任务，可在设置中启用额外的工具和 Skill',
      plugins: [
        {
          id: 'persona',
          name: '@deepseek-ai/dsh-persona',
          // rc.2 起 persona suffix 不再支持 {{cwd}} 模板变量（严格插值，仅 provider/model）；
          // 平台 dsh-working-directory 已给每个会话注入 Current working directory，无需手写。
          config: { prefix: WORKER_PROMPT, includeRuntimeContext: false },
        },
        ...basics,
        { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' },
        ...commonWorkerCapabilities().map(({ plugin }) => plugin),
        { id: 'command-goal', name: '@deepseek-ai/dsh-command-goal' },
        compaction,
      ],
    },
  ]
}
