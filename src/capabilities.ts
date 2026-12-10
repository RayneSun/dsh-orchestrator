import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'

type PluginRow = PresetDefinition['plugins'][number]

/** Lead 挂载与继承 allow 的唯一工具定义。 */
export const leadCapabilities: readonly { plugin: PluginRow; tools: readonly string[] }[] = [
  { plugin: { id: 'tool-web', name: '@deepseek-ai/dsh-tool-web', config: { fetch: true, searchTimeoutMs: 60_000 } }, tools: ['web_search', 'web_fetch'] },
  { plugin: { id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } }, tools: ['glob', 'grep'] },
  { plugin: { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { read: true, readImage: true, write: false, edit: false, applyPatch: false } }, tools: ['read', 'read_image'] },
  { plugin: { id: 'tool-present', name: '@deepseek-ai/dsh-tool-present' }, tools: ['present'] },
]
