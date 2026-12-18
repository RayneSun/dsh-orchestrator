import { defineTool } from '@deepseek-ai/dsh-tools'
import type { MemoryStore } from './store.ts'
import { memoryReadTitle, memoryReadToolName } from './names.ts'

export function createMemoryReadTool(getStore: () => MemoryStore | undefined) {
  return defineTool({
    host: 'independent',
    name: memoryReadToolName,
    presentCall: () => ({ card: 'generic', title: memoryReadTitle, kind: 'read' }),
    description: '按索引中的 ID 读取记忆正文。可附 reference 读取引用，也可单独读取用户画像或助理设定。',
    parameters: {
      id: { type: 'string', description: '长期记忆上下文中的条目 ID。' },
      reference: { type: 'string', description: '引用路径，相对于该条目自身的 references/。' },
      profile: { type: 'boolean', description: '为 true 时读取根目录的用户画像。' },
      personal: { type: 'boolean', description: '为 true 时读取根目录的助理设定。' },
    },
    output: {
      schema: { type: 'json' as const },
      render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
    },
    async execute(input: unknown, { signal }: { signal: AbortSignal }) {
      const store = getStore()
      if (!store) throw new Error('长期记忆在当前 profile 中不可用。')
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('参数须为对象。')
      const { id, reference, profile, personal } = input as Record<string, unknown>
      signal.throwIfAborted()
      if (id === undefined && reference === undefined &&
        (profile === true && personal === undefined || personal === true && profile === undefined)) {
        const result = store.readSummary(profile ? 'profile' : 'personal')
        if (!result) throw new Error('所选记忆文件尚不存在或无法读取。')
        return result
      }
      if (typeof id !== 'string' || (reference !== undefined && typeof reference !== 'string') ||
        profile !== undefined || personal !== undefined) {
        throw new Error('请传入 id 和可选的 reference，或单独传入 profile: true 或 personal: true。')
      }
      const result = store.readEntry(id, typeof reference === 'string' ? reference : undefined)
      if (!result) throw new Error('记忆条目或引用不存在，请核对当前索引和正文链接。')
      return result
    },
  })
}
