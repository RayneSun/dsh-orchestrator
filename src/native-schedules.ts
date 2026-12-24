/** DSH 原生 schedule 工具与定时消息的最小解析边界。 */

export interface ScheduledTurnContext {
  scheduleIds: string[]
  /** 本轮消息实际进入 Worker 的时间，用于计算单次定时执行耗时。 */
  receivedAt: string
}

function textContent(value: unknown): string {
  const content = (value as { content?: unknown } | null | undefined)?.content
  if (!Array.isArray(content)) return ''
  return content.map(block => {
    const type = (block as { type?: unknown } | null | undefined)?.type
    const text = (block as { text?: unknown } | null | undefined)?.text
    return type === 'text' && typeof text === 'string' ? text : ''
  }).filter(Boolean).join('\n')
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function uniqueIds(values: unknown[]): string[] {
  return [...new Set(values.map(nonEmpty).filter((value): value is string => Boolean(value)))]
}

/** 维护轮次只接收单独投递的原生日程，不能夹带真人输入或其他任务。 */
export function maintenanceScheduleId(messages: readonly unknown[]) {
  if (messages.length !== 1) return
  const ids = parseScheduledTurn(messages[0], '')?.scheduleIds
  if (ids?.length === 1) return ids[0]
}

/** 解析 DSH 单次/批量定时消息；source.kind=schedule 但结构不合法时返回 undefined。 */
export function parseScheduledTurn(message: unknown, receivedAt: string): ScheduledTurnContext | undefined {
  const source = (message as { source?: { kind?: unknown } } | null | undefined)?.source
  if (source?.kind !== 'schedule') return undefined
  const text = textContent(message)
  if (text.startsWith('[SCHEDULE REMINDER BATCH]')) {
    const match = text.match(/^reminders_json:\s*(.+)$/m)
    if (!match) return undefined
    try {
      const reminders = JSON.parse(match[1]) as Array<{ schedule_id?: unknown }>
      if (!Array.isArray(reminders)) return undefined
      const scheduleIds = uniqueIds(reminders.map(item => item?.schedule_id))
      return scheduleIds.length > 0 ? { scheduleIds, receivedAt } : undefined
    } catch {
      return undefined
    }
  }
  if (!text.startsWith('[SCHEDULE REMINDER]')) return undefined
  const match = text.match(/^schedule_id_json:\s*(.+)$/m)
  if (!match) return undefined
  try {
    const scheduleIds = uniqueIds([JSON.parse(match[1])])
    return scheduleIds.length > 0 ? { scheduleIds, receivedAt } : undefined
  } catch {
    return undefined
  }
}
