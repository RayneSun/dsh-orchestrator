/**
 * 宿主能力的最小结构化接口。定时任务会话标记通过快照里的
 * hasActiveSchedule 渲染徽标。宿主在启动时、收到 schedule/changed 或 Worker
 * 轮次结束后核对活动日程，标记由快照投影。
 */

/** 宿主 schedule 服务的最小结构化接口（本地声明，不新增包导入）。 */
export interface ScheduleServiceLike {
  catalog(): Promise<readonly { id: string; status: string; target: { kind: string; sessionId?: string } }[]>
}

/** workspace/session-activity 瀑布的活动分组（与 dsh-schedule 上报同构）。 */
export interface SessionActivityGroup {
  kind: string
  items: Array<{ id: string; label: string }>
}
