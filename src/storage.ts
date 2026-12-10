import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { conversationSchema, scheduleObjectSchema, taskSchema } from './types.ts'

export const orchestratorDomain = defineDomain({
  name: 'orchestrator',
  // v3 延用拍平后的记录格式，历史读取兼容由各表 schema 处理。
  version: 3,
  layout: 'per-record',
  tables: {
    conversations: domainTable<string, ReturnType<typeof conversationSchema.parse>>(conversationSchema),
    tasks: domainTable<string, ReturnType<typeof taskSchema.parse>>(taskSchema),
    schedules: domainTable<string, ReturnType<typeof scheduleObjectSchema.parse>>(scheduleObjectSchema),
  },
})
