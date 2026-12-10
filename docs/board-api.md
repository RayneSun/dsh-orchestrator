# dsh-orchestrator 任务看板数据接口（v0.3.25-alpha.9）

> 面向下游（移动端 App）开发者。本文档描述 DSH Orchestrator 插件在 DSH Web（默认 `http://127.0.0.1:3080`）中暴露的任务看板数据结构、状态定义、同步机制与展示建议。
> 当前完整契约与字段变更均在本文；历史发布记录仅供追溯。

**⚠️ v0.3.18 → v0.3.19 破坏性变化（下游必读）**：
1. `task.report` 中的 `result`、`artifacts`、`card` 和 `task.fail` 中的 `error`、`reasonCode` 移到 Task 顶层。
2. 原 `task_update` 拆为四个状态上报工具，用户日程由独立工具维护。
3. domain v3 从新的存储域启动。升级前备份 v1/v2 存储并停用旧 Worker 定时任务。

**v0.3.25-alpha.1** 使用 Interaction Core 0.1.5。新任务的待答由 `pendingRequests` 投影，展示由 `uiRef` 引用。Conversation 保存 Worker `type` 与 `preset`，domain v3 的旧 `general` 和缺类型记录按 `common` 读取。历史问题、答案和卡片仍可读取。

**v0.3.25-alpha.2** 移除自动加载的个人记忆插件和 Lead 记忆门控。看板接口与任务存储契约沿用 alpha.1。

**v0.3.25-alpha.3** 使用 Interaction Core 0.1.6 的弹框和问答卡动效，修复并发推理时 Lead 派发成功却显示本轮失败的问题。看板接口和存储契约沿用 alpha.2。

**v0.3.25-alpha.4** 新问题自动展开任务看板。从看板点击待答入口后才会打开答题框。看板接口和存储契约沿用 alpha.3。

**v0.3.25-alpha.5** 使用 Interaction Core 0.1.7 的深色配色和退场动画。侧栏回答完成后，弹框在退出动画结束时卸载。看板接口和存储契约沿用 alpha.4。

**v0.3.25-alpha.6** 使用 Interaction Core 0.1.8。专项工具和使用说明按受管轮次挂载。看板接口和存储契约沿用 alpha.5。

**v0.3.25-alpha.7** 保留临时停用类型的 Worker 会话绑定，重新启用同一预设后可继续派发。看板字段和存储格式沿用 alpha.6。

**v0.3.25-alpha.8** 按 Worker 当前可用的专项工具注入独立提示词。失效的专项提示词从后续模型输入移除。看板字段和存储格式沿用 alpha.7。

**v0.3.25-alpha.9** 仅在当前主控根预设开放派发与路由查询工具。切换到其他预设会卸载主控工具及策略。看板接口和存储格式沿用 alpha.8。

## 1. 接入方式

### 1.1 数据源

看板数据由插件的 Cordis/typert 远程服务提供，与 Web 前端看板同源。所有数据按主会话隔离：请求携带 `parentSessionId`，只返回该主会话下的子会话与任务。

包身份为 `@cmjt/dsh-orchestrator`，typert descriptor 前缀为 `@cmjt/dsh-orchestrator#orchestrator/`；DSH 暴露的方法路径仍为 `orchestrator/<method>`。

### 1.2 远程方法

**snapshot**（拉取全量）：

| 项 | 值 |
|---|---|
| 远程方法 | `orchestrator/snapshot` |
| 请求 | `{ "parentSessionId": "<主会话 sessionId>" }` |
| 响应 | `{ "conversations": Conversation[], "tasks": Task[], "schedules": Schedule[] }` |
| 排序 | 三个数组均按 `createdAt` 升序 |
| 说明 | Conversation 均为该主会话的子会话；Task 只包含属于这些子会话的任务；Schedule 为主会话 scope 的全部用户日程（跨子会话汇总，`conversationTitle` 投影来源会话名） |

**setScheduleStatus**（用户画勾/取消日程）：

| 项 | 值 |
|---|---|
| 远程方法 | `orchestrator/setScheduleStatus` |
| 请求 | `{ "scheduleId": "sch_<uuid>", "status": "pending" \| "done" }` |
| 响应 | `{ "ok": true }`；scheduleId 不存在时抛错 |
| 说明 | 目标状态只接受 pending / done；done 写 `completedBy: "user"`，pending 清除 completedBy。RPC 不检查原状态；Web 对 cancelled 禁用勾选，App 应遵循相同规则，不可请求设置 cancelled |

作答和媒体由 Core 的 `dshInteraction` 远程服务提供。以 `Conversation.childSessionId` 与 `Task.pendingRequests[].requestId` 订阅共享请求，提交时携带当前 `revision`。Core 仲裁首份有效答复，关闭视图不会取消等待。

上述 RPC 在 Web Remote 客户端另包一层传输结果：成功为 `{ok:true,value:<响应>}`，传输失败为 `{ok:false,error:{message?:string}}`；不要把传输层 `ok` 与方法自身的 `ok` 混淆。

### 1.3 变更通知

任意看板数据变化（任务上报、日程变更、状态流转）后，插件广播 `commands/change` 事件（无载荷）。推荐：进入时拉取 snapshot；订阅 `commands/change` 后重拉；5 秒轮询兜底。一致性锚点：`updatedAt`（Conversation/Schedule）、`revision`（Task）。

## 2. Conversation（子会话）

子会话 = 主会话派发的一个持久工作流（一个工作区、一条独立会话、多轮任务）。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | string | `conv_<uuid>` |
| childSessionId | string | 子会话 DSH 会话 ID；跳转子会话、问题卡作答都用它 |
| parentSessionId | string | 所属主会话 ID（与请求参数一致） |
| type | string | Worker 类型，旧 general 映射到 common。未知值保留供诊断 |
| preset | string? | 新建时绑定的宿主预设。旧 common 按内置预设读取 |
| title | string | 子会话标题（默认=首个任务主题，复用派发可同步更新） |
| workspaceName | string? | 子工作区目录名（英文 slug，位于主工作区内） |
| workspaceDir | string? | 子工作区绝对路径（移动端一般不展示） |
| outline.summary | string | 最近 dispatch 主题链，Host 用 `'｜'` 拼接，最多保留 5 个；供 API 回溯，roster 不读取此字段，也不再由 Worker 上报。outline 仅剩此一个字段（v0.3.17 起大纲死字段 keyFacts/entities/tags/artifacts/openQuestions 删除） |
| activeTaskId | string \| null | 当前进行中的任务 ID |
| lastTaskId | string \| null | 最近一次任务 ID |
| state | ConversationState | `provisioning / running / idle / input_required / failed`。活动任务有 Core 待答时保留 `activeTaskId` 并进入 `input_required`，最后一项待答结束后回 `running`。正常结算后回 `idle` |
| revision | number | 乐观锁版本号，任意字段变化时 +1 |
| hasActiveSchedule | boolean | 仅 snapshot 投影字段（不落库）：任一原生活动 schedule 为 true，否则明确为 false；App 可据此渲染 ⏰ |
| createdAt / updatedAt | string(ISO 8601) | 创建/更新时间 |

### 2.1 模型派发协议（非看板 RPC）

`orchestrator_dispatch` 可选 `type`。新建省略默认为 common，复用省略沿用持久绑定。Host 校验预设实际可用且与存量绑定匹配。派发成功返回 conversationId，`orchestrator_get` 投影会话类型。

## 3. Task（子任务 / TaskRun）

Task 是子会话内的一条工作记录（一次 dispatch 或改单）。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | string | `task_<uuid>` |
| conversationId | string | 所属子会话 |
| parentSessionId | string | 所属主会话 |
| predecessorTaskId | string \| null | 前驱任务（改单/续派时指向被停止的旧任务，否则 null） |
| subject | string | 任务主题（极简，约 10 字，移动端主展示文案） |
| prompt | string | 派发指令原文（内部信息，App 一般不展示） |
| acceptanceCriteria | string? | 验收标准 |
| status | TaskStatus | 任务状态，见 §6 |
| header | string? | 极简状态标题（新上报输入限制 ≤8 字；存储读取不限制旧值长度；折叠态/手机端主展示） |
| progressNote | string? | 一句话进展汇报（拟人风格，实时刷新） |
| pendingRequests | `{ requestId: string, title: string }[]?` | 当前任务关联的 Core 待答摘要，以 Worker 会话为读取范围 |
| questions / answers | array? | 旧任务的只读问题与答案留痕 |
| result | string? | `completed` 时必填：只阐述用户需求的最终结果，不写怎么做，不含过程性内容或文件路径，不重复 card/制品内容 |
| artifacts | string[]? | completed 关键制品文件（子工作区相对路径），由 Lead 通过 present 交付 |
| uiRef | string? | Core 展示引用。仅在授权后可在目标 Lead 会话读取 |
| card | Record<string, unknown>? | 旧任务的只读展示卡片 JSON |
| requestedModel | string? | 本轮最后一次推理实际传入的模型 ID，由 Host 从 DSH `assistant/message` 自动采集 |
| responseModel | string? | 本轮最后一次推理的上游返回模型 ID；为空或缺失时不保存，用于识别网关路由 |
| error | string? | `failed` 时必填：失败原因 |
| reasonCode | BlockReasonCode? | failed 的系统阻碍类别；普通失败不填 |
| cancelledReason | string? | interrupted 时的中断归类（如 parent、手动停止） |
| progressSteps | ProgressStep[] | 多步骤进度清单（来自 Worker 的 todo_write），见 §8 |
| silent | boolean | 会话/任务是否静默；true 时终态不向主会话投递 |
| scheduled | boolean? | 历史兼容字段；不再新增写入，也不驱动看板时钟 |
| scheduleIds | string[] | 当前 Task 创建或关联过的原生 schedule ID；一个 Task 可含多个，删除 schedule 后仍保留历史关联 |
| lastScheduleId | string? | 历史定时上报来源，兼容读取 |
| hasActiveSchedule | boolean | 仅 snapshot 投影（不落库）：scheduleIds 中存在原生活动 schedule 为 true，否则明确为 false；App 可在该 Task 上渲染 ⏰ |
| delivery | Delivery? | 终态投递回执，见 §9；silent 不产生 |
| revision | number | 任务版本号，每次更新 +1 |
| createdAt / updatedAt | string(ISO 8601) | 创建/更新时间 |
| startedAt | string(ISO 8601)? | 第一次进入 running 的时间 |
| endedAt | string(ISO 8601)? | completed/failed/interrupted 的结束时间；input_required 等待期间不设置 |

Host 配对原生 `schedule_create` 的调用与结果并更新 `scheduleIds`。派发使用绑定 Task，定时来源只在可以唯一定位时建立关联。原生定时轮次在 Worker 会话独立执行。

`requestedModel` / `responseModel` 是 Host 生成的只读元数据，**不属于任何 `task_*` 工具的输入字段**。看板模型来源按以下规则计算，下游建议复用同一规则：

- `responseModel` 非空且与 `requestedModel` 不同：显示 `requestedModel-responseModel`，例如 `moma/auto-abc`。
- 两者一致，或 `responseModel` 为空/缺失：显示 `requestedModel`。
- `requestedModel` 缺失（旧任务或尚未产生模型响应）：不展示模型来源。

## 4. Interaction Core 问答与展示

Worker 使用 Core 的 `request_user_input` 或业务 `ask`。看板在 Worker 会话上下文挂载 `RequestView`，使用同一个 `requestId`。任一入口有效作答后关闭该请求的弹框。只要同一任务还有待答请求，任务保持 `input_required`。

Lead 自己的通用提问仅显示在 Lead 会话。Core 处理等待、作答、媒体与撤销，停止和改单时未回答的请求失效。重启后的历史交互只读。

`uiRef` 由 Worker 执行中的 `create_ui` 创建。Orchestrator 验证归属后在终态保存引用，向 Lead 投递前授予指定展示和必要素材的只读访问。看板只读展示旧任务的题干、选项、答复及素材名称。旧相对路径缺少已归档的 Core 媒体授权，历史看板仅展示素材名称。只有旧 `card` 的待投递任务会把正文与制品回投给 Lead，卡片仍可通过看板回看。

## 5. Schedule（用户日程）

主会话 scope 的独立表（domain v3 存储）。一次任务可创建多条；App 可按会话（归属回链）或按时间（日程页）两个维度展示。没有 startAt 的待办在日程页底部“未安排”分组出现（包括只有 endAt 的记录），不进入月历色条。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | string | `sch_<uuid>`；旧 `todo_` id 已废弃，Worker 引用会报不存在 |
| parentSessionId | string | 主会话 ID（scope 归属） |
| conversationId | string | 提出该日程的子会话 ID（归属回链；代办/修改派回此会话） |
| conversationTitle | string | 仅 snapshot 投影，必有字段：来源子会话标题，未找到时为 `''`；日程页渲染「来自 xx」 |
| title | string | 极简标题，≤30 字 |
| allDay | boolean | 全天日程标记；缺省 false（旧记录免迁移） |
| startAt | string? | allDay=true 时为完整纯日期 `YYYY-MM-DD`（必填，不落时区）；否则为 ISO 8601 带时区时间戳（可缺省） |
| endAt | string? | allDay=true 时为完整纯日期，**尾日包含**（11-04 到 11-06 存 `2026-11-06`，单日可省略）；否则为 ISO 8601 时间戳/死线 |
| remindAt | string(ISO 8601)? | 用户提醒时间；不受 allDay 影响，恒为绝对时刻（全天日程也可设提醒） |
| priority | `'P0' \| 'P1' \| 'P2' \| 'P3'` | 四象限；默认 P3 |
| links | `{ url, label? }[]` | http(s) 链接，≤10 |
| attachments | `{ path, name? }[]` | 子工作区相对路径，≤10；展示/打开时拼 `<workspaceName>/<path>` |
| contacts | `{ name, phone?, email?, note? }[]` | ≤5；移动端可渲染 tel:/mailto: |
| location | `{ name, address? }?` | 地点名称与地址 |
| remark | string? | 纯文字备注；联系方式/链接/地点/文件应放结构化字段 |
| status | `'pending' \| 'done' \| 'cancelled'` | done/cancelled 非待处理 |
| completedBy | `'user' \| 'worker'`? | 用户标 done 为 user；Worker 标 done / cancelled 为 worker；恢复 pending 清除 |
| createdAt / updatedAt | string(ISO 8601) | 创建/更新时间 |

时间输入在 Worker 上报时按 allDay 分叉解析，存储后格式互斥：

- **普通日程（allDay=false/缺省）**：startAt/endAt 必须带时刻（`10-29 09:30`、`2026-10-29T09:00`、完整 ISO 8601 均可），归一化为带本地时区的 ISO 8601。**纯日期输入一律拒绝**（含 `10-25` 月-日简写），不再猜测午夜——`2026-11-04` 与 `2026-11-04 00:00` 从此语义可分。
- **全天日程（allDay=true）**：startAt 必填完整纯日期 `YYYY-MM-DD`（不省略年、不带时刻）；endAt 可选、尾日包含、≥ startAt。纯日期不落时区，任何设备时区读取均为同一日历日。
- **模式与时间一起提交**：task_todo 的 `update` 显式提供 allDay 时必须同时携带对应格式的 startAt（全天带纯日期、普通带时刻），只给 allDay 会被 schema 拒绝。省略 allDay 的时间 patch 按普通带时刻语义解析；更新全天纯日期时必须显式带 `allDay: true` 与 startAt。patch 与存量记录合并后，Host 再校验整条记录的时间一致性。
- **先校验再写入**：整批 create / update 校验完成后才开始写入；同一 id 的多个 patch 按顺序合并，归属或时间校验失败时零写入。存储没有跨记录 I/O 事务，磁盘失败或进程崩溃仍可能部分落盘。
- **互斥**：allDay 与 startAt/endAt 格式一一绑定，不存在"全天 + 时刻"混合记录；remindAt 恒为绝对时刻。

> 与 RFC 5545 / MS Graph 的差异：本契约 endAt 为**包含端**（尾日当天有效），迁移自他方日历数据时注意换算（iCal/Graph 的排除端需减一天）。

## 6. TaskStatus 与 Worker 上报协议

**TaskStatus（存储/看板）**：`queued / running / input_required / completed / failed / interrupted`

| 状态 | 含义 | 关键字段 |
|---|---|---|
| queued | 已入队，Worker 轮次未开始 | — |
| running | 执行中 | header / progressNote / progressSteps |
| input_required | 待用户操作。子会话显示内嵌问答，看板提供同一请求的弹框入口 | pendingRequests |
| completed | 完成 | result 必填 |
| failed | 失败（含系统阻碍） | error 必填；系统阻碍加 reasonCode |
| interrupted | 改单接管、用户手动停止或重启恢复 | cancelledReason |

**受管 Worker 工具**

```txt
task_running        { header?, progressNote? }
task_completed      { header?, progressNote?, result: string ★, artifacts?, uiRef? }   成功终态
task_failed         { header?, progressNote?, error: string ★, reasonCode? }          失败终态
task_todo           { create?: ScheduleNew[], update?: ScheduleUpdate[] }   日程 CRUD，与任务状态无关
```

- 专项工具及其模型可见的使用说明只对 Lead 派发的当前受管轮次开放。
- Core 请求处于待答时，Host 投影 `input_required`。
- Task 终态落盘时关闭该代次的 Core 交互，避免 RC1 同一工具批次的后续调用留下待答。领域提交成功后结束本轮，同一轮次的同一终态报告可幂等重试。
- `task_todo` 由 Worker 配置启用，返回最新 `todos`，无任务状态迁移。
- `reasonCode`：`permission_denied / configuration / dependency / network / resource / runtime`。

## 7. 状态映射与展示

| TaskStatus | 建议文案 | 颜色 |
|---|---|---|
| queued / running | 进行中 | 蓝 |
| input_required | 待你操作 | 橙/警告 |
| completed | 已完成 | 绿 |
| failed | 失败 | 红 |
| interrupted | 已停止 | 灰 |

会话头徽标跟随最新任务；静默显示 🚫；Conversation 与 Task 各自的 `hasActiveSchedule` 显示 ⏰。Conversation 只要仍有原生活动 schedule 就显示（兼容未关联的旧数据），Task 只显示自己的活动关联。

**消费方聚合规则**：非 idle 会话（`provisioning / running / input_required / failed`）以 `Conversation.state` 为准，只有 `idle` 才回查 `lastTaskId.status`。待决策事项（`input_required`）因此必须同时体现在 `Conversation.state` 上。

## 8. ProgressStep（多步骤进度）

| 字段 | 类型 | 说明 |
|---|---|---|
| content | string | 步骤描述（≤300 字） |
| status | enum | `pending / in_progress / completed` |

App 渲染建议：列表 + 勾（completed）/ 转（in_progress）/ 空（pending），按数组顺序。

## 9. Delivery（终态投递回执）

任务终态结果通过 outbox 异步送达主会话（Lead），`delivery` 记录投递状态（silent 任务不产生 delivery）：

| state | 字段 | 说明 |
|---|---|---|
| pending | `attempts`, `lastError?` | 待投递 |
| delivered | `deliveredAt`, `messageId` | 已送达 |

投递开关：completed / failed / interrupted 默认开；input_required 恒为关（问题卡只在看板 + 子会话渲染，主会话不参与）。

## 10. 看板层级与展示建议

标题行下方有独立的维度页签：**会话**（会话页）与 **日程**（日历页）。停留在日程页时若有任务更新，会话页签显示未读提醒点（颜色跟最新任务状态：运行/完成绿、失败红、待操作橙），点击看板页签即清除。

**看板页（会话页）**：

1. **会话卡片**：chevron + 属性图标（🚫/⏰）+ title + 最新任务状态徽标 + 打开子会话按钮。
2. **折叠态**：保留问题卡与日程框；可保留“最新任务 · 创建时间 · 耗时”一行。任务体/工作区收起。
3. **问题入口**：位于日程框上方，warn 色入口卡；点击后打开与会话内相同的弹窗。弹窗支持单选、多选、custom 输入，选项预览图片可直接点选；作答后入口消失。
4. **日程框**：位于工作区行上方；折叠/展开恒显；框头 `日程 · N 项待处理`（0 项为“全部完成”）；done/cancelled 灰显划线；优先级胶囊 P0/P1/P2/P3，颜色红/橙/黄/绿；时间窗/提醒渲染为胶囊。
5. **任务框**：圈住多轮；默认折叠只显示最新一轮，框头 `N 轮 · 显示最新`，可展开全部。
6. **任务行**：状态徽标 + subject（有卡片时附卡片徽标）；下一行 `header: progressNote`（running 带 shimmer）；失败可展开错误；completed/input_required 可展开结果/作答；completed 的卡片可展开原始 JSON 预览；浅灰脚注包含创建时间、实时耗时和右对齐的“本次结果由…提供”，路由不一致时悬浮可分别查看传入/返回模型。

**日程页（日历页）**：

- 月历：FullCalendar Breezy / Indigo，周一起始，‹ / 今天 / › 导航；今天与选中日高亮；日程按 P0 红、P1 橙、P2 黄、P3 绿显示色条，跨天连续、跨周自动续接，高密度日期折叠为「+N」。
- 选中日列表：默认今天；标题「M 月 D 日 周X · N 项」；已过期未完成的日程置顶「已过期」分组（红字）；每行下方「来自 {conversationTitle}」来源回链。
- 未安排：无 startAt 的待办集中在底部，按 P0→P3、同优先级 createdAt 由近及远排序；cancelled 不展示。
- 两页共用日程行，均显示 P0–P3 优先级胶囊，点行展开详情（备注/链接/附件/联系人/地点胶囊）；月历与两页列表共用同一份 snapshot，用户勾选或 Worker 更新后统一刷新。

## 11. 同步与兼容性注意

- snapshot 使用当前严格 schema；不做旧版本记录迁移。
- **v0.3.25-alpha.1** 接入 Interaction Core。`answerTaskQuestions`、`questionRequests`、`answerDirectQuestion` 和旧媒体路由退役。Task 使用 `pendingRequests` 和 `uiRef`。旧答案中的标签继续按原样回看。

- **v0.3.23 → v0.3.24**：Worker 的 `task_schedule` 更名 `task_todo`，无旧工具别名；其返回清单叫 `todos`。snapshot、存储表和看板 RPC 继续叫 `schedules`，下游无需调整字段名。
- **v0.3.18 → v0.3.19（破坏性）**：
  - `task.report` / `task.fail` 包裹层删除：`report.result / report.artifacts / report.card` → `task.result / task.artifacts / task.card`；`fail.error / fail.reasonCode` → `task.error / task.reasonCode`。
  - Worker 协议：单工具 `task_update` 拆为四个状态工具；待办/日程由独立工具管理，状态上报不再携带 `schedules`。当时名为 `task_schedule`，后续更名见上方 v0.3.24 记录。
  - domain v3 不接纳 v1/v2 数据，升级前备份并移出旧域；保留备份及原 DSH transcript，新版需新建会话。
- **v0.3.17 → v0.3.18**：snapshot / RPC 和存储格式不变，无新增 status，无 schema 迁移。`Snapshot` 与 RPC 请求类型从原有 Zod schema 推导；`snapshotResultSchema` 移至 types.ts，remote.ts 保留重导出。生命周期修复会使遗留等待任务在重启后进入已有 interrupted 状态。
- 以下为历史变更记录，包含当时的方案用语；当前问题卡以 §4 为准。
- **v0.3.13 → v0.3.14 破坏性变化**：
  - `TaskStatus` 删除 `blocked`；系统阻碍并入 `failed.fail.reasonCode`。
  - `task.error / task.reasonCode / task.remediation` 删除；改为 `task.fail = { error, reasonCode? }`。
  - `task.title` 改名 `task.header`。
  - `task.question` 字符串删除；改为 `task.questions: QuestionItem[]`。
  - `task.summary` 删除；`Conversation.outline.summary` 由 Host 自动维护。
  - `task_update` Worker 状态删除 `blocked`；`fail` 对象必填；`userTodos` 全状态开放。
  - 新增 `answerTaskQuestions` RPC；问题卡可三处作答。
- **v0.3.16 → v0.3.17 新增字段**：
  - `TaskReport.card?: Record<string, unknown>`：dsh-ui 展示卡片 JSON；仅 `status=completed` 时存在。App 可先渲染原生控件，无法识别时降级为 JSON 预览或忽略。
  - 终态投递给 Lead 的文本会包含 Worker `result` 和序列化后的 `dsh-ui` 围栏；App 若解析主会话文本，需保留围栏原文以供 dsh-genui 客户端渲染。
  - `Conversation.outline` 仅剩 `summary`；`keyFacts / entities / tags / artifacts / openQuestions` 死字段删除（此前恒为空数组，无消费方）。
  - `Conversation.todos` 彻底删除（v0.3.15 已移入顶层 `snapshot.schedules`，本版起旧记录中的残留数据直接丢弃，不再迁移）。
- **v0.3.14 → v0.3.15 破坏性变化**：
  - `userTodos` 协议改名 `schedules`（无别名）；id 前缀统一 `sch_`（存量迁移分配全新 id，旧 `todo_` id 失效）。
  - `Conversation.todos` 删除；改为顶层 `snapshot.schedules: Schedule[]`（主会话 scope，含 `conversationId`/`conversationTitle`）。
  - RPC `setTodoStatus` → `setScheduleStatus`（请求字段 `todoId` → `scheduleId`）。
  - 新增看板「日程」页签（月历）；日程无时间字段时不进日程页。
- 下游不应持久化 snapshot 作为长期数据；以 `revision`/`updatedAt` 做增量判断，重拉即可。
- App 按当前主会话取数，切换主会话必须重新拉取。

## 12. 提醒时间的执行边界

`Schedule.remindAt` 是供 App 通知使用的提醒时间元数据；本插件仅校验、持久化与展示，不会据此启动到点消息。需要 Agent 到点执行并回报时，使用 DSH 原生定时任务；它与用户日程是不同机制。
