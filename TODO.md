# TODO · Interaction Core 全量迁移

将问答、媒体和结果卡切到 Interaction Core。Orchestrator 保留派发、Worker 会话、任务状态、日程和结果投递。以下清单记录实现状态，目标 RC1 Web、故障注入和回滚验收见第 6 节。

2026-12-09 已将 `@cmjt/dsh-orchestrator@0.3.25-alpha.1` 与 `dsh-interaction-core@0.1.5` 部署到 3080。两份归档先在隔离 3081 完成 Edge 双向作答及结果投递验收。部署记录见[里程碑](docs/milestones/interaction-core-alpha.md)。

同日，3080 已升级到 `@cmjt/dsh-orchestrator@0.3.25-alpha.2`，移除个人记忆依赖及其安装缓存。认证页面与 Interaction Core 样式通过冒烟检查。

同日，3080 已升级到 `@cmjt/dsh-orchestrator@0.3.25-alpha.3` 和 `dsh-interaction-core@0.1.6`。新会话已验证派发、双端作答、跨标签页关闭弹框及结果回投。

同日，3080 已升级到 `@cmjt/dsh-orchestrator@0.3.25-alpha.4`。新问题自动展开侧栏，点击待答入口后才打开答题框。已停用 Web profile 的 PPT 工作流并验证历史问题只显示 Core 回执。

同日，3080 已安装 `@cmjt/dsh-orchestrator@0.3.25-alpha.5` 和 `dsh-interaction-core@0.1.7` 并重启。3080 的深色和退场交互由用户验收。

本轮验收候选为 `@cmjt/dsh-orchestrator@0.3.25-alpha.7` 与 `dsh-interaction-core@0.1.8`。隔离 3081 已完成联验、重启、回滚及重新升级，3080 继续运行上段版本。

2026-12-10 候选更新为 `@cmjt/dsh-orchestrator@0.3.25-alpha.8` 与 `dsh-interaction-core@0.1.8`。专项提示词单独注入，随当前实际可用的工具生效和撤销。两份原包已通过隔离 3081 联验。

同日经用户授权，3080 已升级到 `0.3.25-alpha.8`。保留原有 Core 0.1.8 和 PPT 安装，使用 3080 实际 Core 归档在隔离环境联验，重启后认证首页返回 HTTP 200。

同日经用户授权，3080 已升级到 `0.3.25-alpha.9`。`orchestrator_dispatch` 和 `orchestrator_get` 仅挂载于当前主控根预设，切出后卸载，工具执行时复核实际预设。隔离 Web 已复验普通预设、切出和切回主控，3080 重启后认证首页返回 HTTP 200。

## 1. 对齐双仓契约与发布基线

| 归属 | 交付范围 |
| --- | --- |
| Interaction Core | 原生工具执行上的 `ask`、`show`、`push`，请求生命周期、答复仲裁、媒体授权、共享卡身、展示引用与只读回放。 |
| Orchestrator | Worker 目录与预设、执行和任务绑定、状态迁移、定时来源、看板弹框规则、结果投递与重试。 |
| Worker 业务插件 | 原生业务工具、专用卡身与业务数据校验。通用提问使用 Core `request_user_input`，专用交互在业务工具内调用 Core `ask`。Lead 派发时可使用 Orchestrator 的专项工具。 |

- [x] **双方**以 DSH `0.2.2-rc.1` 的隔离 Web profile 锁定接口。记录 Core 归档版本、包名、Host/Web 服务和验收组合。
- [x] **Orchestrator**将 Core 负责的接口缺口经用户审阅后发给 Interaction Core「主线」。以接口文档、可安装归档和验证结果作为接入依据。
- [x] **Core**提供公开的 Host 绑定和 Web 作答入口。冻结原生调用关联、执行撤销、媒体与展示授权契约。状态接入提供通用受信身份和事件回执。
- [x] **Orchestrator**声明固定的 Core 同伴版本，加载器在同一 profile 启用一份 Core Host 和 Web。Host 注入 `dshMasterInteraction`，Web 注入 `dshInteractionClient`。

## 2. Worker 目录、受管执行与 Lead 路由

- [x] Worker 目录替代 `modes.ts`。`workers/catalog.ts` 负责目录和校验，`workers/execution.ts` 按 RC1 消息和轮次跟踪执行，`workers/tools.ts` 注册专项工具，`interaction.ts` 对接 Core，`service.ts` 创建和恢复会话。
- [x] `orchestrator_dispatch.type` 选择 Worker，省略时新建使用 `common`、复用沿用原类型。工具 DSL 保持稳定，Lead 在每步推理前刷新可派发目录，Host 派发时校验当前 preset。缺失、停用、损坏或与内置 preset 冲突的条目拒绝派发。
- [x] 新会话保存 Worker 类型和 preset，同一 preset 写入 session header 及挂载。复用前验证 Lead 归属、原类型和实际绑定。存量 `general` 与缺类型记录按 `common` 读取。
- [x] 以可信的 Lead 派发消息和实际进入的轮次绑定 Task 执行。`task_running`、`task_completed`、`task_failed` 共用一个专项工具实现。`task_todo` 在内置 `common` 的受管轮次默认开放，专用 Worker 在目录中按需启用。独立提示词从同一步可用的专项工具生成，继续共用 DSH `when` 门控。工具撤销后，从后续模型输入中移除对应提示词，保留专用 preset 的 persona 和其他上下文。执行仍重验任务归属和代次。
- [x] 改单落盘后撤销旧代次、Core 待答及两级 inbox 的旧派发，再取消原轮次并注入新任务。故障注入覆盖三处写入与取消失败，真实 RC1 覆盖旧代次、停止、超时、卸载及重启。等待中的 Worker 保留原会话身份。
- [x] 通用 persona、默认模型与权限仅应用于 `common`。专用 Worker 沿用预设，通过绑定测试覆盖创建、复用和冷恢复，真实 RC1 验收见第 6 节。
- [x] `conversationCandidates` 为当前 Lead 提供 ID、主题、摘要、状态和更新时间，roster 已复用。Jev 的真人消息前置接入、模型、索引与自动派发留待后续。

## 3. 双入口阻塞问答

- [x] **Core**提供按来源会话和请求 ID 订阅的 `RequestView`。提交携带 `revision`，Core 仲裁首份有效答复。视图断线时只读，重连刷新快照。
- [x] **Core**按原生根调用关联和撤销请求，支持 `timeoutMs: null` 与取消信号。Orchestrator 改单时撤销旧派发的根调用。
- [x] **Core**提供授权工作区媒体，校验工作区边界、文件类型和 100 MiB 上限，支持音视频 Range。大文件和权限实测见第 6 节。
- [x] **Orchestrator**的 Lead 和 common 统一使用 Core `request_user_input` 并以 `timeoutMs: null` 等待。受管 `ask` 通过原生调用归属投影。领域继续使用 `input_required`，旧 `task_input_required` 的注册、工具输入和提示词已移除。
- [x] 看板保存待答标识和摘要。新请求自动展开侧栏，点击相应入口才打开 Core 答题框。多个请求保留各自入口，当前答题框保持焦点。
- [x] 请求离开 `pending` 后关闭对应弹框，Worker 保留只读回执；手动关窗只卸载视图。活动任务在最后一项待答结束后回到 `running`，待答期间可以上报进展。

## 4. 进展、终态与结果交付

- [x] **双方**使用 `orchestrator.task.*@1` 归档受管报告。Core `accepted` 确认归档，Worker 工具等待独立的编排领域提交后再返回成功。普通状态归档与重放用于读取。
- [x] **Orchestrator**在串行提交时重验受管代次，按执行代次和报告指纹幂等落盘。Task 终态落盘即关闭本次执行的 Core 交互，领域提交后调用 `concludeTurn`。覆盖 Core 已收录但任务提交失败后的重试，拒绝旧代次重试。原生日程保留 Task 关联，状态工具移除 `scheduleId` 输入。
- [x] `task_todo` 直连编排领域。原生日程继续触发并按来源关联和投影活动标记。独立定时轮次在 Worker 会话执行和反馈，结算与回投由受管派发驱动。
- [x] **Core**提供 `create_ui`、GenUI Skill 和引用渲染，按会话保存展示授权，目标会话可读取指定展示及必要素材。无权读回与授权重启复验见第 6 节。
- [x] **Orchestrator**通过 `task_completed.uiRef` 引用本次执行的展示，投递前授予 Lead 只读访问。静默及关闭投递时跳过授权，旧修订的回写不覆盖新结果。已接收通知的进程内重试会优先确认原消息或补写回执。
- [x] 旧待投递记录缺 `uiRef` 时交付文本和制品，Task `card` 保留供看板 `LegacyCardView` 只读回看。Core 0.1.7 的 `normalizeLegacyCard` 返回展示描述，`grantDisplay` 授权已经归档的 `uiRef`，新引用需由活跃原生执行创建。存量回投无需注册引用或创建授权，已覆盖 outbox 恢复用例。

## 5. 同版切换与删除旧链路

- [x] 删除本仓旧问答仲裁、媒体路由、三个问答 RPC 和会话级表单。部署与打包只使用 Core 的问答及渲染服务，旧 GenUI 依赖及技能已移除。
- [x] domain v3 存量 Conversation、Task 和日程通过隔离 Web 回读。旧题干、选项、答案及素材名称在看板只读回放，成对旧归档通过回滚和重新升级。旧终态素材的播放边界见审查记录。
- [x] README、AGENTS、看板接口和里程碑已同步。目录管理界面、正式专用 Worker/PPT 业务迁移和 Jev 实装列后续。

## 6. 验收门槛

各 Alpha 当时的用例数和真实 Web 结果见 [里程碑](docs/milestones/interaction-core-alpha.md)。下列用例用于本次候选归档，历史部署记录可作为对照。

- [x] 在隔离 RC1 Web 用冻结归档验证 Worker 和看板分别提交、对侧关闭、两端只恢复一次及关窗后重开。Core 用实际 RC1 验证并发、非法答案、断线重连、多个并行问题、原生停止和撤销后迟到调用。
- [x] Core 用实际 RC1 回归图片、音视频、视频封面、文本与 PDF。工作区相对路径授权、浏览器越过 8 MiB 的 Range 播放、100 MiB 边界和未授权读取拒绝均通过。真实 Web 中停止 Worker 可结束无超时问答。
- [x] 用真实 RC1 验证 `common`、外部 preset、私有工作区、内置 `request_user_input` 和专用 `ask`，逐项核对受管、独立、手工、定时轮次的工具及使用说明。单测覆盖 `general`、停用、失效、改绑与重新启用后复用原工作区，原生回归覆盖取消失败的改单。
- [x] 覆盖终态落盘失败、重复上报、静默及关闭投递、跨会话授权、无权访问、授权失败重试、双仓重启后的回读、历史围栏及旧待投递降级。隔离 RC1 实测一次单条触发及一次双条批量触发，原 Task 保留三条日程归因。
- [x] 218 项 Vitest、Host/Client 类型检查、构建、打包校验和原生 RC1 回归通过。隔离 3081 用同一组最终归档完成联验、重启、降级回读和重新升级。

### 审查发现与复验

- **同批工具**。RC1 在 `concludeTurn` 后仍执行同批后续工具。真实 RC1 与 Web 已复验终态后提问不会留下待答，且同批终态重试可取得原回执。
- **改单与 inbox**。撤销时按消息 ID 移除旧派发，并保留真人与日程消息。真实 RC1 的取消成功和失败均验证了旧派发不会进入模型。
- **Worker 目录**。现有 Lead 会话在下一次推理时能看到已登记 preset 的装载和卸载。宿主在实际派发时再次校验绑定。暂时停用可保留原绑定，重启会清理旧待答，重新启用后可继续派发。RC1 可能保留历史上下文快照，路由以最新目录为准。
- **历史问答媒体**。看板复用 Core `LegacyCardView` 展示旧题干、选项、答复及素材名称。旧 `/api/orchestrator/question-media` 仅对 `input_required` 或进程内直接请求授权，终态返回 404。旧 Task 只保存工作区相对路径，缺少 Core 请求或展示的归属与归档素材。Core 的 `grantWorkspaceMedia` 要求活跃的原生执行，`workspaceMedia` 要求对应请求或展示已登记素材。若要让切换前的终态素材可预览，需要 Core 提供历史媒资授权契约。
- **Core Web**。Core 0.1.8 用真实 RC1 的旧历史消息验证了合法 `dsh-ui` JSON 围栏的只读回放，普通 JSON 保持代码展示。

本轮在隔离 Edge 用旧终态任务样本验证题干、选项、选项 ID 对应的显示名称、自由文本答案和素材标注。Core 0.1.7 归档另验证了最大题量拆卡和无授权旧图片路径被拒绝。

回投的进程内重试可以确认原消息。进程在消息接收和 outbox 回执之间崩溃，或未确认的 Lead 会话被替换时，仍可能重复投递。
