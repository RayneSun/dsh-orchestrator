# Navi 任务看板数据接口

> 本文对应 `@cmjt/dsh-orchestrator@0.4.5`。接入其他版本时，请使用对应 Release 附带的接口文档。

任务通过 `pendingRequests` 投影待答，通过 `uiRef` 引用 Interaction Core 的展示。当前配套版本见 [部署与回滚](deployment.md)。

## 1. 接入方式

### 1.1 数据源

看板数据由插件的 Cordis/typert 远程服务提供，与 Web 前端看板同源。快照按 `parentSessionId` 隔离。无权访问主会话时请求失败。无权访问的子会话及其任务、历史来源和日程均不返回。

包身份为 `@cmjt/dsh-orchestrator`，typert descriptor 前缀为 `@cmjt/dsh-orchestrator#orchestrator/`；DSH 暴露的方法路径仍为 `orchestrator/<method>`。

### 1.2 远程方法

**leadBinding**（读取固定会话）

调用 `orchestrator/leadBinding`，请求为 `{}`，返回 `{ sessionId: string | null }`。未绑定或无权访问时返回 `null`。Web 冷启动时据此过滤左栏，并在 DSH 恢复固定会话后打开看板。读取不触发创建或认领。

**openLead**（打开司南）

调用 `orchestrator/openLead`，请求为 `{}`，返回 `{ sessionId: string }`。旧客户端传入的 `workspaceId` 仅作兼容接收。未绑定时，宿主按真实路径创建或复用 `~/Navi`，只从该工作区的可访问司南根会话中选择。有任务记录的优先，其次为有对话内容的会话，最后为空白会话。同一档优先复用最近更新的会话。找不到候选时在该工作区创建。绑定保存在同一存储域的 `bindings/lead.json` 中，后续可跨工作区复用。已绑定会话被归档或失去访问权限时返回错误。此方法只在主动打开司南时调用。固定会话的预设投影未就绪时短暂重试。预设已经变化且会话有内容时保留原数据并报错。

DSH RC3 的插件实例在运行期间限制原生创建、切换预设和分叉。仅入口能初始化固定主会话。空白主会话按原 ID 恢复，普通新会话跳过该 ID。白日梦和断舍离按已登记的会话与工作目录创建各自的维护会话。升级宿主时需复测这些方法与原生插槽。

**snapshot**（拉取全量）：

| 项 | 值 |
|---|---|
| 远程方法 | `orchestrator/snapshot` |
| 请求 | `{ "parentSessionId": "<主会话 sessionId>" }` |
| 响应 | `{ "conversations": Conversation[], "tasks": Task[], "schedules": Schedule[], "archivedSources"?: ArchivedSource[] }` |
| 排序 | 三个数组均按 `createdAt` 升序 |
| 说明 | Conversation 包含可访问且未归档的子会话。Task 仅包含这些子会话的任务。Schedule 汇总可访问子会话的个人日程，含已归档来源，`conversationTitle` 为来源会话名 |

归档后的会话与任务不再出现在 `conversations`、`tasks` 中。若有历史投递或关联日程，`archivedSources` 提供对应的 `{ id, title, parentSessionId, childSessionId, workspaceDir?, messageIds: string[] }`，用于将历史来源显示为不可跳转的「已归档」引用，并定位日程附件。日程仍可独立勾选。

**archiveConversation**（用户确认永久归档）

| 项 | 值 |
|---|---|
| 远程方法 | `orchestrator/archiveConversation` |
| 请求 | `{ parentSessionId: string, conversationId: string, revision: number }` |
| 响应 | `{ ok: true }`，已归档时幂等成功 |
| 校验 | 主会话归属和主、子会话访问权限。使用打开确认框时的 Conversation 版本，版本变化后刷新并重新确认 |

此操作不可撤销。宿主使用 DSH 原生归档停止执行和关联定时任务，撤销待答，清除待投递结果。历史 ID 不再接受查询和派发。看板应在成功后刷新快照。

司南工具 `orchestrator_archive({ conversationIds: string[] })` 接受一个或多个 ID，返回 `{ archived: string[], skipped: { conversationId, error }[] }`。普通会话仅在用户明确要求清理或放弃事项时使用。「断舍离」使用同一工具，只能归档本轮候选，提交前重新检查资格和版本，禁止强制停止。

**setScheduleStatus**（用户画勾/取消日程）：

| 项 | 值 |
|---|---|
| 远程方法 | `orchestrator/setScheduleStatus` |
| 请求 | `{ "scheduleId": "sch_<uuid>", "status": "pending" \| "done" }` |
| 响应 | `{ "ok": true }`。日程不存在、已作废、来源缺失或无权访问主会话或子会话时返回错误 |
| 说明 | 目标状态只接受 pending / done。done 写 `completedBy: "user"`，pending 清除 completedBy。已作废日程应禁用勾选 |

作答和媒体由 Core 的 `dshInteraction` 远程服务提供。以 `Conversation.childSessionId` 与 `Task.pendingRequests[].requestId` 订阅共享请求，提交时携带当前 `revision`。Core 仲裁首份有效答复，关闭视图不会取消等待。

上述 RPC 在 Web Remote 客户端另包一层传输结果：成功为 `{ok:true,value:<响应>}`，传输失败为 `{ok:false,error:{message?:string}}`；不要把传输层 `ok` 与方法自身的 `ok` 混淆。

设置页通过 `orchestrator/capabilityCatalog({})` 读取 Standard 可共享的工具、Skill 和当前 profile 发现的随包模块。响应为 `{ tools: string[], skills: string[], modules: CapabilityModule[] }`。`modules` 包含通过校验的 YAML 模板，字段见[能力模块](capability-modules.md)。保存启用配套时，`orchestrator/checkWorkerTools` 接受 `{ tools: string[], target?: "lead" | "worker" }`，返回 `{ missing: string[] }`。省略 `target` 时检查通用执行。检查计入目标预设的内置能力及 Standard 中可独立调用的工具。Skill 是否可用取决于本次调用的工作区。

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
| outline.summary | string | Host 用 `'｜'` 拼接最近的派发主题，最多保留 5 个，供 API 回溯 |
| activeTaskId | string \| null | 当前进行中的任务 ID |
| lastTaskId | string \| null | 最近一次任务 ID |
| state | ConversationState | `provisioning / running / idle / input_required / paused / failed`。待答和暂停均保留 `activeTaskId`。正常结算后回 `idle` |
| revision | number | 乐观锁版本号，任意字段变化时 +1 |
| hasActiveSchedule | boolean | 仅 snapshot 投影字段（不落库）：任一原生活动 schedule 为 true，否则明确为 false；App 可据此渲染 ⏰ |
| createdAt / updatedAt | string(ISO 8601) | 创建/更新时间 |

### 2.1 模型派发协议（非看板 RPC）

`orchestrator_dispatch` 可选 `type`。新建省略默认为 common，复用省略沿用持久绑定。Host 校验预设实际可用且与存量绑定匹配。派发成功返回 conversationId，`orchestrator_get` 投影会话类型。

`prompt` 保留用户输入的措辞、限定条件和格式，只补充执行所需且已由对话或会话记录确认的信息。

## 3. Task（子任务 / TaskRun）

Task 是子会话内的一条工作记录，可由一次派发、改单或通用子会话续聊中的首条有效状态上报开启。

| 字段 | 类型 | 说明 |
|---|---|---|
| id | string | `task_<uuid>` |
| conversationId | string | 所属子会话 |
| parentSessionId | string | 所属主会话 |
| predecessorTaskId | string \| null | 前驱任务（改单/续派时指向被停止的旧任务，否则 null） |
| subject | string | 任务主题（极简，约 10 字，移动端主展示文案） |
| prompt | string | 派发内容原文（内部信息，App 一般不展示） |
| status | TaskStatus | 任务状态，见 §6 |
| header | string? | 极简状态标题（新上报输入限制 ≤8 字；存储读取不限制旧值长度；折叠态/手机端主展示） |
| progressNote | string? | 一句话进展汇报（拟人风格，实时刷新） |
| pendingRequests | `{ requestId: string, title: string }[]?` | 当前任务关联的 Core 待答摘要，以 Worker 会话为读取范围 |
| pause | `{ reason: string, instruction: string, pausedAt: string }?` | 暂停文案和时间。打开所属 Conversation 的 childSessionId |
| pauseRequestId | string? | 暂停时投影已核验的 Core 请求 ID。旧记录可缺省，恢复时清除 |
| pausedMs | number? | 已结束的暂停累计毫秒数，缺省为 0 |
| lastResumedAt | string(ISO 8601)? | 最近一次续接时间 |
| questions / answers | array? | 旧任务的只读问题与答案留痕 |
| result | string? | `completed` 时必填：只阐述用户需求的最终结果，不写怎么做，不含过程性内容或文件路径，不重复 card/制品内容 |
| artifacts | string[]? | completed 关键制品文件（子工作区相对路径），在子会话显示为原生文件卡，并随结果通知交给 Lead |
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
| startedAt | string(ISO 8601)? | 派发被接收后的任务启动时间 |
| endedAt | string(ISO 8601)? | completed/failed/interrupted 的结束时间；input_required 等待期间不设置 |

Host 从 RC1 的 `tools/result` 读取 `schedule_create` 的结构化结果，校验根调用后更新 `scheduleIds`。派发使用绑定 Task，定时来源可唯一定位时建立关联。原生定时轮次在 Worker 会话独立执行。

`requestedModel` / `responseModel` 是 Host 生成的只读元数据，**不属于任何 `task_*` 工具的输入字段**。看板模型来源按以下规则计算，下游建议复用同一规则：

- `responseModel` 非空且与 `requestedModel` 不同：显示 `requestedModel-responseModel`，例如 `moma/auto-abc`。
- 两者一致，或 `responseModel` 为空/缺失：显示 `requestedModel`。
- `requestedModel` 缺失（旧任务或尚未产生模型响应）：不展示模型来源。

## 4. Interaction Core 问答与展示

Worker 使用 Core 的 `request_user_input` 或业务 `ask`。看板在 Worker 会话上下文挂载 `RequestView`，使用同一个 `requestId`。任一入口有效作答后关闭该请求的弹框。只要同一任务还有待答请求，任务保持 `input_required`。

Lead 自己的通用提问仅显示在 Lead 会话。Core 处理等待、作答、媒体与撤销，停止和改单时未回答的请求失效。重启后的历史交互只读。

`uiRef` 由 Worker 执行中的 `create_ui` 创建。Navi 验证归属后在终态保存引用，向 Lead 投递前授予指定展示和必要素材的只读访问。看板只读展示旧任务的题干、选项、答复及素材名称。旧相对路径缺少已归档的 Core 媒体授权，历史看板仅展示素材名称。只有旧 `card` 的待投递任务会把正文与制品回投给 Lead，卡片仍可通过看板回看。

Worker 需要交付卡片时填写 `task_completed.uiRef`。若把完整的 `dsh-ui` 引用围栏写进 `result`，Host 会提取单个引用并按同一规则验证归属。重复的同一围栏会合并，出现不同引用时由 Worker 明确选择一张再提交。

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

**TaskStatus（存储/看板）**：`queued / running / input_required / paused / completed / failed / interrupted`

| 状态 | 含义 | 关键字段 |
|---|---|---|
| queued | 已入队，Worker 轮次未开始 | — |
| running | 执行中 | header / progressNote / progressSteps |
| input_required | 待用户操作。子会话显示内嵌问答，看板提供同一请求的弹框入口 | pendingRequests |
| paused | 当前轮次结束，等待用户在原来的子会话发送新消息。Conversation 同步为 paused，保留 activeTaskId | pause |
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

- 通用子会话持续挂载上报工具及「任务上报」提示词，专用 Worker 按受管轮次装配。上报只写入当前绑定任务。Worker 开工和关键进展时用 `task_running` 更新看板，准备好制品、展示卡和待办更新后单独提交终态。
- Core 请求处于待答时，Host 投影 `input_required`。
- Task 终态落盘时关闭该代次的 Core 交互，避免同一工具批次的后续调用留下待答。成功结算后生成原生文件卡，模型仍可在本轮继续回复。同一轮次的同一终态报告可幂等重试。
- `task_todo` 由 Worker 配置启用，返回最新 `todos`，无任务状态迁移。其提示词说明用户待办、内部步骤和会话原生日程的各自用途。
- `reasonCode` 取值为 `permission_denied / configuration / dependency / network / resource / runtime`。

### 暂停与续接

受管业务工具先保存现场，通过当前问题的 `run.push` 发送 `orchestrator.task.paused@1`，负载为 `{ requestId, reason, instruction }`，幂等键建议使用 `pause:${requestId}`。三个字段都是非空字符串，最大长度分别为 200、120 和 500。收到 accepted 或 duplicate 后完成原问题的成功回执，再通知 DSH 结束本轮。受管运行可用 `orchestrator.taskPauseProtocolVersion === 1` 检测支持。Host 核对同一根工具调用的成功回执、`concludesTurn` 和正常轮次结束后提交暂停。

看板通过 Core 的 RequestView 观察本窗口的提交回执。答复被接受，且暂停快照匹配当前司南会话、子会话、活动任务和请求时，复用「打开子会话」入口。切走或超时后仍可手动打开。快照不暴露内部暂停事件和队列消息 ID。

用户在原来的子会话中发送的首条合格消息进入新轮次时，恢复同一 Task。入轮后持久化并广播 `commands/change`。打开历史、保存草稿、暂停前已在队列中的输入和单独触发的原生日程均保持暂停。合格真人消息和日程同批进入时仍可续接。重启保留已经落库的暂停任务。

通用子会话在上一任务结算后收到真人消息时，首条通过校验且被 Core 接受的 `task_running`、`task_completed` 或 `task_failed` 在同一 Conversation 下创建新 Task。看板沿用当前会话的卡片，经 `commands/change` 刷新，新任务默认静默。普通聊天保留上一轮任务，单独调用 `task_todo` 只更新待办。真人消息与有效的司南派发同批入轮时使用派发所绑定的任务。

[从产品源码构建暂停与续接演示](demo/README.md)

## 7. 状态映射与展示

| TaskStatus | 建议文案 | 颜色 |
|---|---|---|
| queued | 排队中 | 蓝 |
| running | 进行中 | 蓝 |
| input_required | 待你操作 | 橙/警告 |
| paused | 任务暂停 | 橙/警告 |
| completed | 已完成 | 绿 |
| failed | 失败 | 红 |
| interrupted | 已中断 | 灰 |

会话头徽标跟随当前或最近任务。静默图标取自任务的 `silent`。定时图标取自会话的 `hasActiveSchedule`，包括尚未关联到任务的原生活动日程。Task 的 `hasActiveSchedule` 仅反映它自身关联的活动日程。

Web 看板优先显示当前轮的待答状态，其次使用该轮任务的状态。按 `activeTaskId ?? lastTaskId` 查不到有效任务时使用 `Conversation.state`。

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

## 10. Web 看板展示

司南页头「子会话」「日程」分别打开 DSH 原生标签 `orchestratorBoard` 和 `orchestratorSchedule`，两者可同时保留。空白会话由欢迎页操作区提供同样的入口。日程或文件处于前台时，新任务只更新提醒点。司南、看板、来源引用与可视化标签共享同一父会话的快照订阅。

- 按 `activeTaskId ?? lastTaskId` 定位当前轮，校验主会话和子会话归属。失效指针显示刷新入口。点击会话标题展开或收起详情，历史轮次留在子会话。
- 按待操作、暂停、失败、进行中、排队、初始化、中断、完成、空闲排序。同状态下有 pending 用户日程的会话优先，再按更新时间降序和会话 ID 排序。前三类归入「优先处理」。其余按本地周一划分本周、上周、更早，时间顺序回跳时用行内标记。
- 折叠保留待答、暂停、用户日程、模型、创建与更新时间、耗时和进入子会话的入口。定时与静默图标分别来自会话的 `hasActiveSchedule` 和当前任务的 `silent`。原生定时与用户日程独立。
- 待答入口取当前轮的 `pendingRequests`，按 `requestId` 去重。答题走 Core 的 `RequestView` 和 `CardDialog`。点击任务制品或日程附件时按来源 Worker 会话读取当前文件，预览与下载分开。可视化标签按原任务 ID 读取 `uiRef`，历史 `card` 只读。
- 首条进度到达前，排队和执行中各自显示等待提示。进行中默认折叠，常显 header 和 progressNote。没有进度正文时可显示 progressSteps 中正在执行的步骤。存在步骤时，点击标题展开清单和完成数。新快照保留当前折叠选择。底栏取任务更新时间，恢复执行时用「已恢复」替代耗时。任务结束后保留真实结果和可操作的文件卡。
- 司南图标随 DSH 的 turn-process 行挂载。轮次开始即显示，思考、调用工具和输出正文期间保持可见。原生耗时、折叠、停止和失败提示均由 DSH 控制。司南原生文件卡的下载操作使用当前会话、事件序号和文件索引匹配 present 记录，沿用 DSH 的文件读取、保存和预览。
- 同轮只有一条 orchestrator 类型的 turn-trigger 时，通过已送达的 delivery.messageId 唯一匹配子会话，将该行替换为图标右侧的来源链接。普通消息、定时、context、未匹配和重复 ID 保留原生展示。来源、本窗口确认的暂停操作和「打开子会话」均通过 DSH 原生导航进入 Worker，只有这条路径提供「返回司南」。

**日程页（日历页）**

- 月历：FullCalendar Breezy / Indigo，周一起始，‹ / 今天 / › 导航；今天与选中日高亮；日程按 P0 红、P1 橙、P2 黄、P3 绿显示色条，跨天连续、跨周自动续接，高密度日期折叠为「+N」。
- 选中日列表：默认今天；标题「M 月 D 日 周X · N 项」；已过期未完成的日程置顶「已过期」分组（红字）；每行下方「来自 {conversationTitle}」来源回链。
- 未安排：无 startAt 的待办集中在底部，按 P0→P3、同优先级 createdAt 由近及远排序；cancelled 不展示。
- 两页共用日程行，均显示 P0–P3 优先级胶囊，点行展开详情（备注/链接/附件/联系人/地点胶囊）；月历与两页列表共用同一份 snapshot，用户勾选或 Worker 更新后统一刷新。

## 11. 同步与存量兼容

- 按当前主会话拉取 snapshot，切换主会话时重新拉取。使用 `revision` 和 `updatedAt` 判断状态是否变化。
- domain v3 的旧 `general` 和缺类型会话按 `common` 读取，旧问答与展示按 §4 回看。旧存储域的升级步骤见 [部署与回滚](deployment.md)。

## 12. 提醒时间的执行边界

`Schedule.remindAt` 是供 App 通知使用的提醒时间元数据；本插件仅校验、持久化与展示，不会据此启动到点消息。需要 Agent 到点执行并回报时，使用 DSH 原生定时任务；它与用户日程是不同机制。

## 受管制品的交付动作

Worker 通过 `task_completed.artifacts` 提交工作区内的文件，成功结算后由 DSH 在子会话显示原生文件卡。同一份制品无需再调用 `present`。独立会话和直接执行的原生定时轮次仍可使用 `present`。

专用 Worker 的制品工具可在有效的受管调用中使用 `ctx.orchestrator.registerWorkerArtifactDelivery(exec, { path, deliveryId })`。`path` 使用 Worker 工作区相对路径，`deliveryId` 使用 Core 中同一动作的 ID。登记回执含任务 ID、派发代次、源会话、调用和根调用 ID，以及真实路径和 SHA-256。工具成功且制品出现在 `task_completed.artifacts` 后，登记随任务结算持久化。

Lead 在对应结果通知的轮次调用原生 `present` 后，Navi 读取 `deliverables/presented`，校验通知、当前工作区归属和文件摘要，再用 Core 的 `confirmDelivery(sourceSessionId, deliveryId, { presentationSessionId, callId, fileIndex, artifactId })` 关联文件卡。相同制品再次呈现时采用更新的实际坐标，保留同一动作。
