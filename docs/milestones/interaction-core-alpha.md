# Interaction Core Alpha 接入记录

## Worker 目录与执行

- `orchestrator_dispatch.type` 选择已加载的 Worker preset。Conversation 持久保存类型和 preset，存量 `general` 经 domain v3 schema 读取为 `common`。
- RC1 的 inbox claim、消息入轮、原生工具根调用和执行 token 决定任务归属。状态上报只对受管派发开放。专用 Worker 可在目录中启用 `task_todo`。
- 手工追加和原生日程直接在 Worker 会话运行。原生 `schedule_create` 结果仍按来源关联 Task，活动标记继续更新。
- 改单立即撤销旧执行，随后取消旧轮次。终态结算以执行代次和报告指纹幂等，重试可补齐未写成功的 Conversation。Lead roster 复用按所属主会话筛选的候选查询。

## 同版切换

- `@cmjt/dsh-orchestrator@0.3.25-alpha.1` 与 `dsh-interaction-core@0.1.5` 成对安装。公开服务键为 `dshMasterInteraction` 和 `dshInteractionClient`。
- Lead 与通用 Worker 使用 Core 内置提问。宿主授权当前工作区素材，并保留等待至有效作答或取消的策略。看板按来源会话和请求 ID 订阅同一张卡。
- 受管状态归档到 Core，终态回执取决于编排状态提交。展示引用由当前 Worker 执行创建，投递到 Lead 前经 Core 授权。
- 老任务中的问题、答案和卡片可从看板只读回看。没有 `uiRef` 的旧待投递任务仍交付文本与制品。
- 容器验证使用 `/opt/dsh-0.2.2-rc.1` 的实际 CLI。使用同一对 tgz 进行隔离 Web 验收和 3080 安装，切换前备份目标 profile。

## 2026-12-09 部署验证

- Orchestrator 全量 216 项测试通过，Host/Client 类型检查、构建和打包校验通过。Core 用容器内 `0.2.2-rc.1` 实测原生执行、认证网关、撤销和重启回放。
- 隔离 3081 的 Edge 双标签使用同一份候选包。从看板回答第一题后 Worker 显示回执，从 Worker 回答第二题后看板自动关闭弹框。工作区附件可读，Lead 收到并渲染授权后的结果卡。
- 同一组归档已安装到 3080，安装后的 Host 与 Web bundle 和归档内容相符。认证页面与 Core 样式返回 HTTP 200，Edge 只读冒烟验证两个客户端模块正常挂载，主控预设可选。原 Web profile 备份位于容器 `/root/.dsh/.interaction-rollback-wkUDCn/web`。

## Alpha.2 移除个人记忆依赖

- 移除 `@cmjt/dsh-personal-memory` 的依赖、插件加载及 Lead 记忆策略。清理工作区安装副本、3080 Web profile 的旧插件配置、macOS pnpm 元数据和容器 pnpm 中该包的索引及 37 个独占文件。原有个人记忆数据库保留。
- Host/Client 类型检查、构建、打包校验和 204 项测试通过。3081 验证后将同一份 `0.3.25-alpha.2` 归档安装到 3080，核对已安装的 JavaScript bundle 和归档内容相符。清理缓存后，3080 的认证页面与 `dsh-interaction-core@0.1.5` 样式返回 HTTP 200。

## Alpha.3 提问界面与派发修复

- Core 0.1.6 的共享弹框自带样式作用域。看板使用单层卡面和右上角关闭按钮，会话问答卡与看板弹框支持入场动画及减少动效设置。
- Orchestrator 的 Lead 与 Worker 推理守卫按宿主 `sessionId` 区分请求。并发回归覆盖 Worker 已领取派发、尚未确认入轮时 Lead 的后续推理。
- 两份归档在 3081 的 RC1 Web 完成双标签页验收。看板先作答，Worker 接着作答并关闭另一标签页仍打开的弹框，Lead 收到结果卡。Host/Client 类型检查、205 项测试、构建及打包校验通过。3080 的「水果选择」仍在等答复，保留了运行中的会话。

- 用户确认后，在 3080 安装同一份 Orchestrator `0.3.25-alpha.3` 与 Interaction Core `0.1.6` 归档。旧「水果选择」轮次在重启恢复时标记为中断。新会话使用实际模型通过派发、看板和 Worker 双端作答、跨标签页关闭弹框及结果回投。结算首次因模型用了 `progress_note` 被参数校验拒绝，随后重试通过。部署前的配置与编排存储备份位于容器 `/root/.dsh/.fruit-question-alpha3-rollback.aVwVfF`。

## Alpha.4 侧栏待答入口

- 新问题自动展开任务看板，点击侧栏中的待答入口才打开 Core 答题框。Demo 复用 Core 的 `RequestView`、`CardDialog` 和 Web 构建样式。
- 3080 的 PPT 工作流曾为同名工具挂载额外的旧提问框。停用 Web profile 的 PPT bundle 后，历史提问仅显示 Core 回执。PPT 保留安装和数据。
- Host/Client 类型检查、205 项测试及打包校验通过。两标签页联调通过后，把同一归档部署到 3080。新会话实测侧栏自动展开、点击后打开答题框、提交和任务完成。Core 继续使用 `0.1.6`。

## Alpha.5 深色卡面与答题退场

- Core 0.1.7 在宿主未提供卡面颜色时使用随主题变化的回退值。真实 RC1 深色主题中待答卡采用宿主深色底，标题和题干保持清晰。
- 看板在请求完成时保留题面，待共享弹框退场后卸载。后台标签页直接完成关闭，避免切回后残留旧弹框。
- 3081 同版双包已通过深色弹框和前后台双标签页作答验收，Demo 使用同一套 Core 组件及 Web 样式。3080 保留 alpha.4 与 Core 0.1.6。

- 2026-12-09 将两份通过 3081 验收的归档安装到 3080 并重启。部署前的 Web profile 与编排存储备份位于容器 `/root/.dsh/.theme-exit-alpha5-rollback.LEPTGB`。3080 的交互由用户验收。

## Alpha.6 工具范围与迁移验收

- Lead 派发轮次才获得 `task_running`、`task_completed`、`task_failed` 与按配置启用的 `task_todo`。工具定义和模型使用说明共享可见性门控，外部 preset 保留自身 persona。`task_running` 和两个终态通过 Core `push` 归档，`task_todo` 写入编排日程。
- 改单写入失败时补偿部分存储变更。终态落盘即关闭本次派发的 Core 交互，防止同批次的后续提问遗留待答。取消旧派发时保留同一 inbox 的真人消息和定时提醒。进程内回投重试优先确认已接收的消息。
- Core 0.1.8 恢复旧 `dsh-ui` JSON 围栏的只读回放。看板旧任务保留题干、选项、作答和素材名称，切换前的终态素材沿用原有授权边界。
- 隔离 3081 使用 DSH 0.2.2-rc.1 和真实 Edge，验证 Lead 原位问答、进展、日历、看板展开、双端作答、深色与减少动效、完成与失败详情、手动停止、同批终态后提问和重启恢复。模型应答由验收脚本提供。Core 另外验证并发答复、断线重连、媒体 Range、授权、超时、卸载及历史回放。
- 216 项 Vitest、两端类型检查、构建和包清单通过。使用这两份原包在隔离 3081 从 alpha.6 与 Core 0.1.8 回滚到 alpha.5 与 Core 0.1.7，再重新升级，确认已完成与失败任务、全天日程和授权后的结果卡仍可读取。

## Alpha.7 最终隔离验收

- 区分暂时停用和已失效的持久 Worker 绑定。通过停用、重启、拒绝派发、重新启用与复用原会话的回归，已改绑的预设仍按配置故障处理。
- 218 项 Vitest、Host/Client 类型检查、构建和打包校验通过。使用最终原包重跑四组 Orchestrator 原生 RC1 回归，Core 原生执行和鉴权套件通过。相同原包在隔离 Web 复验工具全链路与界面、单条和双条原生提醒、进程恢复、旧问答及历史内容回读。降回 alpha.5 与 Core 0.1.7，再切回 alpha.7 与 Core 0.1.8，任务、日程和授权结果卡保持可读。
- Orchestrator `0.3.25-alpha.7` 归档 SHA-256 为 `ee614c61606c26c88c70ab717b322425289c4444f8252f937f16d0e568162d99`。Core `0.1.8` 归档 SHA-256 为 `0c81c3565251100be156e02d38534663d29cbacbd2a2bca4f02be60cdd3b7d69`。

## Alpha.8 专项提示词按轮次注入

- 2026-12-10 将专项规则从工具描述提取为独立运行时提示词。每条规则随对应工具开放。旧运行时快照只撤除已失效的专项说明，保留工作区和专用 preset 的其他上下文。
- 219 项 Vitest、Host/Client 类型检查、构建与打包通过。原生 RC1 捕获模型输入，核对独立、派发、手工、定时轮次及外部完整 persona，验证 `task_todo` 按配置同步出现。隔离 3081 复跑派发、两端问答、状态结算、原生日程和结果回投。
- `0.3.25-alpha.8` 归档 SHA-256 为 `b4917b4437fa7c1009c78c3daa901971608a8b844d2baecbd6a93dd42e7d011e`。配套 Core 继续使用 `0.1.8`。
- 经用户明确授权，3080 已从 alpha.6 升级到 alpha.8。现有 Core 与 PPT 安装及 Web profile 配置保留。3080 现用的 Core 0.1.8 归档 SHA-256 为 `41ed032d8fdb0766ccfd2b3b4d1ab7ee490fde2d2a88f64406528b0222cd865c`，该原包已与 alpha.8 在隔离环境实测。重启后的认证首页返回 HTTP 200，部署前备份位于容器 `/root/.dsh/.worker-guide-alpha8-rollback.CSFNEf`。

## Alpha.9 主控工具随预设卸载

- 处理会话切出主控预设的事件，卸载派发、路由查询和主控工具策略。派发和查询在工具解析与执行时均核对当前实际挂载的主控根预设。
- 220 项 Vitest、两端类型检查、构建和打包通过。隔离 RC1 复现 alpha.8 的切换残留，并验证 alpha.9 下新建普通会话、切出和切回均取得正确工具与权限。双端问答、结算和原生日程通过回归。
- 2026-12-10 经用户授权，将同一份 `0.3.25-alpha.9` 归档安装到 3080 并重启。归档 SHA-256 为 `adf76f239716ebb2f7152a1e1421c30cd812a5159c8e34fd48f4845dc37ee01b`。认证首页返回 HTTP 200，Core、PPT 与 Web profile 配置保留。部署前备份位于容器 `/root/.dsh/.orchestrator-0.3.25-alpha.9-rollback.4VXsQH`。

## Alpha.11 Worker GenUI

- 通用 Worker 与沿用宿主技能目录的专用 Worker 获得 Core 的 `genui` 技能和 `create_ui`。自管技能目录的预设继续装配自己的工具组合。沿用已部署的 PPT 预设切换、派发校验与模型回退行为。
- 221 项 Vitest、两端类型检查、构建与打包校验通过。使用最终归档和 3080 实际 Core 归档，在隔离 RC1 中验证独立与受管 Worker 均能读取 `genui` 并通过 `create_ui` 得到 `uiRef`。隔离 Web 使用 3080 实际 PPT 归档通过预设切换回归。
- 2026-12-10 将 `0.3.25-alpha.11` 部署到 3080 并重启，认证首页返回 HTTP 200。安装包 SHA-256 为 `41f4f71db5c1ddb9d9868d4d4650b2ebcd21c0faaebdb5c597af9f9492afcc8d`。保留 Core 0.1.8、PPT 1.2.0-alpha.1 和原 Web 配置。回滚备份位于容器 `/root/.dsh/.orchestrator-0.3.25-alpha.11-rollback.lY0Fbu`。

## 通用执行白名单开发验收

- 通用执行统一采用内置与启用模块的工具白名单、隔离的 Skill 目录及完整 persona。插件设置支持为同一 Web profile 添加、编辑、启停和删除能力模块。受管任务工具及其提示仍按派发轮次提供。
- 通过 223 项 Vitest、两端类型检查、构建和打包校验。原生 RC1 验证独立和受管执行、Core GenUI、Skill 直接调用、历史指令撤回与专项工具结算。隔离 3081 验证实际浏览器保存、同一会话能力即时变更和刷新读回，并通过现用 PPT 专用预设切换回归。

## 设置入口与展示回投验收

- 「任务编排」移到「插件 → 内置插件配置」，与「PPT 工作流」同级。隔离 Web 中实测新入口可读取默认模型、终态投递开关与已保存的能力模块。
- 3080 的「装大象」任务在 `task_completed.result` 中交付了标准围栏。Task 缺少结构化 `uiRef`，因此 Lead 收到了文本引用但没有展示授权。当前结算会从完整围栏提取单一引用、验证本次派发归属并通过现有 outbox 授权。
- 隔离 3081 使用与 3080 相同的 Core 0.1.8 归档重现只提交结果围栏的情况。新 Task 保存了 `uiRef` 并完成投递，浏览器在主会话中显示可视化卡片。237 项 Vitest、两端类型检查和打包校验通过。

## Alpha.12 部署

- 2026-12-10 将 `0.3.25-alpha.12` 安装到 3080 并重启，认证首页返回 HTTP 200。安装包 SHA-256 为 `f7340f8c4d1b274a45dd31cc42c330b75e367639c4713003ded8fdab53f3a544`。包内的五个运行入口均与隔离环境已验收的候选一致。
- 保留当前 Core 0.1.8、PPT 1.2.0-alpha.1 和 Web 配置。安装前的 Web profile 和编排存储备份位于容器 `/root/.dsh/.orchestrator-0.3.25-alpha.12-rollback.sUD1xu`。

## Alpha.13 生成式 UI 提示词

- Worker 可以使用 Core `create_ui` 和 `genui` Skill 时自动注入独立的「生成式 UI」提示词。任一能力撤回后，后续推理会移除该段。通用执行的扩展模块设置会检查填写的工具是否可用。
- 240 项 Vitest、两端类型检查、构建和打包校验通过。使用最终归档与 3080 同版 Core，在隔离 RC1 中验证独立与派发会话的真实模型输入，以及提示词撤回和恢复。
- 2026-12-10 将同一份 `0.3.25-alpha.13` 归档安装到 3080 并重启。归档 SHA-256 为 `4d479b9e055ce5335830a3637833e451675d9f775faebb6db4c3be321daec374`。认证首页返回 HTTP 200，安装入口与归档逐字节一致。继续使用 Core 0.1.8 与 PPT 1.2.0-alpha.1。Web profile 与编排存储备份位于容器 `/root/.dsh/.orchestrator-0.3.25-alpha.13-rollback.zPP97v`。

## Alpha.14 标准模式能力接入

- 通用执行通过模块名单引入标准模式可独立调用的工具和配套 Skill。模块停用会撤回独有能力。工具已由宿主共享注册时延用原装配方式。
- 241 项 Vitest、两端类型检查、构建和打包校验通过。使用最终归档在隔离 RC1 实测标准模式注册的 PPT 工具、Skill 启停和原有专项工具及 GenUI 回归。
- 2026-12-10 将 `0.3.25-alpha.14` 安装到 3080 并重启，认证首页返回 HTTP 200。归档 SHA-256 为 `b47f2138798f218ccedfc4a58e309b85f6bc4539f598057bde16480c82b77538`。Web profile 与编排存储备份位于容器 `/root/.dsh/.orchestrator-0.3.25-alpha.14-rollback.74lPv0`。现场 Core 0.1.8 与 PPT 1.2.0-alpha.1 沿用原安装。

## Alpha.15 模块独立保存与预设卸载复验

- 隔离 3081 浏览器验证模块独立保存，工具名无效时保留草稿，刷新后读回完整字段。已打开的通用执行会话可热启停 PPT 工具，`image_generate` 经本地模拟服务返回 PNG。
- 审查后用本地 RC1 原生运行时复验保存后的首轮。仅在 Standard 注册的真实 PPT 工具与 Skill 能及时使用。源预设卸载后旧工具调用失效，模型输入撤回历史 Skill 指令。
- 原生用例另外验证 Core GenUI 标题出现和撤回、独立与受管 Worker 采用各自的结果交付说明、受管工具按轮次准入、展示引用须来自同一次派发。
