import { describe, expect, it } from 'vitest'
import { orchestratorDomain } from '../src/storage.ts'
import { createTask, snapshotResultSchema } from '../src/types.ts'

describe('orchestrator 存储域', () => {
  it('v3 拍平存储不接纳旧版本，四张独立表保持 per-record 布局', () => {
    expect(orchestratorDomain.version).toBe(3)
    expect(orchestratorDomain.layout).toBe('per-record')
    expect(orchestratorDomain).not.toHaveProperty('compatibleVersions')
    expect(Object.keys(orchestratorDomain.tables)).toEqual(['bindings', 'conversations', 'tasks', 'schedules'])
  })

  it('读入旧任务时剥离已废弃字段，仍可生成看板快照', () => {
    const task = createTask({
      id: 'task', parentSessionId: 'parent', conversationId: 'conversation', predecessorTaskId: null,
      subject: '旧任务', prompt: '请查看原文\n\n    引用\n',
    })
    const storedTask = orchestratorDomain.tables.tasks.valueSchema.parse({ ...task, acceptanceCriteria: '旧字段' })
    expect(snapshotResultSchema.parse({ conversations: [], schedules: [], tasks: [storedTask] }).tasks)
      .toEqual([{ ...task, hasActiveSchedule: false }])
  })
})
