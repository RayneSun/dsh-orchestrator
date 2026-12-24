import { describe, expect, it } from 'vitest'
import { NAVI_ENGLISH_NAME, NAVI_NAME } from '../src/identity.ts'
import { deliveryNotice, LEAD_PROMPT, renderWorkerCapabilities, todoStatusSection, WORKER_PROMPT } from '../src/messages.ts'
import { createConversation, createTask, type ConversationRecord, type TaskRecord } from '../src/types.ts'

describe('deliveryNotice 用户待办/日程段', () => {
  const baseTask = (): TaskRecord => ({
    ...createTask({ id: 't1', parentSessionId: 'p1', conversationId: 'c1', predecessorTaskId: null, subject: '查距离', prompt: 'p' }),
    status: 'completed',
    result: '安贞最近',
  })

  it('有待办/日程时附带 pending 清单与代办指引；没有时不带该段', () => {
    const conv: ConversationRecord = {
      ...createConversation({ id: 'c1', childSessionId: 's1', parentSessionId: 'p1', title: '体检' }),
    }
    const schedules = [
      {
        id: 'todo_1', conversationId: 'c1', parentSessionId: 'p1', title: '拨打预约电话', remark: '工作日 8:00-17:00', endAt: '2026-10-27T23:59:59+08:00',
        status: 'pending' as const, priority: 'P3' as const, links: [], attachments: [], contacts: [], createdAt: '2026-10-23T00:00:00Z', updatedAt: '2026-10-23T00:00:00Z',
      }, {
        id: 'todo_2', conversationId: 'c1', parentSessionId: 'p1', title: '已完成事项', status: 'done' as const, completedBy: 'user' as const, priority: 'P3' as const, links: [], attachments: [], contacts: [],
        createdAt: '2026-10-23T00:00:00Z', updatedAt: '2026-10-23T00:00:00Z',
      },
    ]
    const text = deliveryNotice(baseTask(), conv, schedules)
    expect(text).toContain('用户待办/日程')
    expect(text).toContain('[todo_1] 拨打预约电话')
    expect(text).toContain('结束 10-27')
    expect(text).toContain('复用上面的 conversationId 派发，prompt 保留用户要求并带上对应待办/日程 id')
    expect(text).toContain('办完后将该事项标记为完成')
    expect(text).not.toContain('task_todo')
    expect(text).not.toContain('todo_2')
    const without = deliveryNotice(baseTask(), conv, [])
    expect(without).not.toContain('用户待办/日程')
    expect(without).not.toMatch(/present|dsh-ui/)
  })
})

describe('deliveryNotice 文件和卡片交付', () => {
  const task: TaskRecord = {
    ...createTask({ id: 't1', parentSessionId: 'p1', conversationId: 'c1', predecessorTaskId: null, subject: '写诗', prompt: 'p' }),
    status: 'completed',
    result: '诗已写好',
  }

  it('有文件时要求先用 present 交付', () => {
    const conv = createConversation({ id: 'c1', childSessionId: 's1', parentSessionId: 'p1', title: '写诗', workspaceName: 'poem-markdown' })
    const text = deliveryNotice({ ...task, artifacts: ['poem.md'] }, conv)
    expect(text).toContain('poem-markdown/poem.md')
    expect(text).toContain('回复前必须调用 present 交付')
    expect(text).toContain('路径仅供 present 使用，不要写进正文')
    expect(text).toContain('紧扣用户原始需求，只说结果，不补充执行过程')
    expect(text).not.toContain('dsh-ui')
  })

  it('把复述要求紧贴卡片围栏，有文件才附上 present 的提示', () => {
    const uiRef = 'ui_12345678-1234-1234-1234-123456789abc'
    const cardNotice = '最终回复必须逐字包含下面完整的 dsh-ui 围栏。卡片已回答用户问题时，直接输出围栏即可。\n\n'
      + `\u0060\u0060\u0060dsh-ui\n${uiRef}\n\u0060\u0060\u0060`
    const cardOnly = deliveryNotice({ ...task, uiRef, artifacts: [] })
    expect(cardOnly.endsWith(cardNotice)).toBe(true)
    expect(cardOnly).not.toContain('present')

    const withFile = deliveryNotice({ ...task, uiRef, artifacts: ['poem.md'] })
    expect(withFile).toContain('回复前必须调用 present 交付')
    expect(withFile.endsWith(cardNotice)).toBe(true)
  })
})

describe('todoStatusSection 投递附言', () => {
  const base = {
    createdAt: '2026-10-23T00:00:00Z', updatedAt: '2026-10-23T00:00:00Z',
  }
  it('pending 全列含 id；用户标完成的列出防重复代办；worker 标完成与 cancelled 不提', () => {
    const text = todoStatusSection([
      { ...base, id: 'todo_1', title: '买火车票', startAt: '2026-10-20T00:00:00+08:00', endAt: '2026-10-25T23:59:59+08:00', status: 'pending', priority: 'P3' as const, links: [], attachments: [], contacts: [] },
      { ...base, id: 'todo_2', title: '取快递', status: 'done', priority: 'P3' as const, links: [], attachments: [], contacts: [], completedBy: 'user' as const },
      { ...base, id: 'todo_3', title: '已代办的', status: 'done', priority: 'P3' as const, links: [], attachments: [], contacts: [], completedBy: 'worker' as const },
      { ...base, id: 'todo_4', title: '作废的', status: 'cancelled', priority: 'P3' as const, links: [], attachments: [], contacts: [] },
    ])
    expect(text).toContain('[todo_1] 买火车票（10-20 → 10-25） — 待处理')
    expect(text).toContain('[todo_2] 取快递 — 用户已自行标记完成，不要重复代办')
    expect(text).not.toContain('todo_3')
    expect(text).not.toContain('todo_4')
  })
  it('全天日程纯日期标签：不经 Date.parse，直接月-日展示（含跨天）', () => {
    const text = todoStatusSection([
      { ...base, id: 'sch_1', title: '十一假期', startAt: '2026-10-01', endAt: '2026-10-07', status: 'pending', priority: 'P3' as const, links: [], attachments: [], contacts: [] },
      { ...base, id: 'sch_2', title: '生日', startAt: '2026-11-04', status: 'pending', priority: 'P3' as const, links: [], attachments: [], contacts: [] },
    ])
    expect(text).toContain('[sch_1] 十一假期（10-1 → 10-7）')
    expect(text).toContain('[sch_2] 生日（11-4 起）')
  })

  it('空清单或全无可提项时不产生片段', () => {
    expect(todoStatusSection([])).toBe('')
    expect(todoStatusSection([{ ...base, id: 'todo_1', title: 'x', status: 'cancelled', priority: 'P3' as const, links: [], attachments: [], contacts: [] }])).toBe('')
  })
})

describe('prompt 编排约定', () => {
  it('Lead 固定提示词保留路由规则，能力和上报协议由各自的运行时上下文提供', () => {
    expect(LEAD_PROMPT.startsWith(`你是${NAVI_NAME}（${NAVI_ENGLISH_NAME}）`)).toBe(true)
    expect(LEAD_PROMPT).not.toMatch(/制作 PPT|DSH-UI 可视化|ECharts|数学函数图像|记忆管理/)
    expect(LEAD_PROMPT).toContain('需要进一步执行的任务交给具备相应能力的 Worker')
    expect(LEAD_PROMPT).toContain('按「Worker 能做什么」选择通用或专用预设')
    expect(LEAD_PROMPT).not.toContain('task_completed')
    expect(LEAD_PROMPT).not.toContain('task_todo')
    expect(LEAD_PROMPT).not.toContain('schedule_create')
    expect(LEAD_PROMPT).not.toContain('list/keyvalue')
    expect(LEAD_PROMPT).not.toContain('startAt/endAt/remindAt')
  })

  it('归档必须由用户明确提出，临时停止和文件清理不触发归档', () => {
    expect(LEAD_PROMPT).toMatch(/仅当用户明确.*归档子会话时，调用 orchestrator_archive/)
    expect(LEAD_PROMPT).toContain('暂时停止、修改需求、清理文件或任务自然完成时不要归档')
    expect(LEAD_PROMPT).toContain('范围或意图不清楚时先询问')
  })

  it('派发保留用户原文，只补充必要且已确认的信息', () => {
    expect(LEAD_PROMPT).toContain('# 决策与派发')
    expect(LEAD_PROMPT).not.toMatch(/# 决策流程|## 任务派发指南/)
    expect(LEAD_PROMPT).toContain('prompt 尽量原样使用用户输入，保留限定条件、引用和格式')
    expect(LEAD_PROMPT).toContain('只补充执行所必需、且已由当前对话或会话记录确认的信息')
    expect(LEAD_PROMPT).toContain('不要自行添加要求、推断偏好、扩展范围或规定执行步骤、工具与技术方案')
    expect(LEAD_PROMPT).toContain('按照下方的输出规范回复用户')
    expect(LEAD_PROMPT).toContain('以 ```dsh-ui 开头、以单独的 ``` 结尾')
    expect(LEAD_PROMPT).toContain('同一信息只在一个载体出现')
  })

  it('Worker 能力章节保留描述与派发类型', () => {
    const text = renderWorkerCapabilities(['制作可交互的图表与表格'], [])
    expect(text).toContain('- 扩展能力：制作可交互的图表与表格')
    expect(text).toContain('用户待办/日程管理')
    expect(text).toContain('联网检索与信息整理')
    expect(text).toContain('可派发类型')
    expect(text).not.toMatch(/环境能力索引|^[- ]*(工具|Skills)：/m)
  })

  it('common persona 不携带仅在派发轮次可用的专项说明', () => {
    expect(WORKER_PROMPT).not.toMatch(/task_\*|task_(running|completed|failed|todo)|uiRef|reasonCode/)
    expect(WORKER_PROMPT).not.toMatch(/用 present|登录、扫码|下单、支付/)
  })

  it('Lead 保留等待答复的规则，通用执行的提问说明由能力配套提供', () => {
    expect(LEAD_PROMPT).toContain('等待实际答复')
    expect(LEAD_PROMPT).not.toContain('request_user_input')
    expect(WORKER_PROMPT).not.toMatch(/# 用户交互|等待实际答复|request_user_input/)
  })

  it('Worker prompt 约定重复模式主动建议定时任务', () => {
    expect(WORKER_PROMPT).toContain('反复定期出现')
    expect(WORKER_PROMPT).toContain('schedule_create 绑定本会话')
  })

})
