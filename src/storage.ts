import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { conversationSchema, scheduleObjectSchema, taskSchema, type TaskRecord } from './types.ts'

// 旧 v3 记录可继续读取，移除的字段只在存储边界剥离。
const storedTaskSchema = z.preprocess(value => {
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'acceptanceCriteria')) return value
  const { acceptanceCriteria: _removed, ...record } = value as { acceptanceCriteria: unknown }
  return record
}, taskSchema)

export const orchestratorDomain = defineDomain({
  name: 'orchestrator',
  // v3 延用拍平后的记录格式，历史读取兼容由各表 schema 处理。
  version: 3,
  layout: 'per-record',
  tables: {
    bindings: domainTable<string, { sessionId: string }>(z.strictObject({ sessionId: z.string().min(1) })),
    conversations: domainTable<string, ReturnType<typeof conversationSchema.parse>>(conversationSchema),
    tasks: domainTable<string, TaskRecord>(storedTaskSchema),
    schedules: domainTable<string, ReturnType<typeof scheduleObjectSchema.parse>>(scheduleObjectSchema),
  },
})
