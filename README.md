# DSH Orchestrator

`@cmjt/dsh-orchestrator` 为 DSH Web 提供主控助理、持久执行会话和任务看板。**0.4.4** 新增长期记忆、白日梦和任务暂停续接，任务交付的文件会在子会话显示为原生文件卡。在同一 profile 安装并启用必需的 `@cmjt/dsh-interaction-core@^0.3.0`。Node.js 要求 `^24.22.3 || >=26.13.1`。

DSH 的 manifest 兼容范围为 `>=0.3.0-rc.1 <0.4.0-0`，开发锁定 `0.3.0-rc.3`。已覆盖的宿主版本与实际部署版本见[部署与回滚](docs/deployment.md)。

- [能力模块配置与 YAML 接入](docs/capability-modules.md)
- [长期记忆、旧插件切换与回滚](docs/memory.md)
- [看板及受管制品接口](docs/board-api.md)
- [部署、隔离验收与回滚](docs/deployment.md)

## 主控与执行

安装后新会话默认使用「主控助理」预设 `may-orchestrator-lead`。Lead 通过 `orchestrator_dispatch` 后台派发，用 `orchestrator_get` 读取结果与进展。同一事项的追加和改单沿用原会话和工作区。首次派发为 Worker 创建小写短横线命名的独立工作目录，同名自动追加序号。

`may-orchestrator-worker`（通用执行）是独立的根会话，使用自己的工作区、任务历史和 DSH 原生日程。受管轮次使用 `task_running` 上报进展，`task_completed` 交付结果、文件和可选的 Core 展示卡，`task_failed` 报告失败。通用执行的 `task_todo` 维护需要用户本人推进的待办。专项工具按受管轮次装配，普通手工消息和原生日程独立运行。

待答问题在 Worker 会话和看板显示，共享首份有效答案。用户停止或改单时撤销旧派发和待答。完成、失败以及用户手动停止默认通知 Lead，可在设置中按状态关闭，也可将派发设为静默。任务进展和结果始终保存在看板。

Lead 的固定清单约束继承工具，第三方在会话作用域直接注册的工具由宿主管理。受管的通用执行在会话没有已选沙箱模式时使用 `danger-full-access`，显式权限选择会保留。专用 Worker 沿用自身预设的工具、persona、模型与权限。[Lead 提示词](prompts/lead.md)与[通用执行提示词](prompts/worker.md)随插件分发。

## 看板与设置

成功派发后，Lead 顶部出现「任务看板」入口。会话页展示进度、待答、日程、历史结果与制品，可直接打开子会话。日程页提供支持跨天事件的月历和「未安排」分组。两页都可以勾选用户日程。需要助理到点执行时，使用 Worker 的原生日程工具。

业务插件交还操作后，任务看板显示「任务暂停」。点「打开子会话」进入原子会话并发送消息，原任务随新轮次恢复，主会话看板自动同步。[从产品源码构建交互演示](docs/demo/README.md)。

「插件 → 内置插件配置 → 主控模式」可以设置通用执行默认模型和推理强度、结算通知，以及 Lead 与通用执行各自可用的工具、Skill 和提示词。现有 Worker 保持原模型，目录确认原模型失效后才重选。能力可以手工配置、导入 YAML，或随配套插件提供。[配置和准入规则](docs/capability-modules.md)。

随包模块声明的配套默认启用，已有配套的开关即时保存。

「长期记忆」默认打开。主控助理、通用执行和标准模式共用所在 profile 的 Markdown 记忆。开关即时保存，关闭后保留文件。升级旧 Hippocampus 前先核对记忆目录。[旧插件切换与回滚](docs/memory.md#旧插件切换与回滚)

长期记忆启用后，DSH「自动化任务」会显示可单独管理的「白日梦」，默认每周五 14:00 整理记忆。首次运行创建专用会话，之后复用。[白日梦的执行范围](docs/memory.md#白日梦)

## 专用 Worker 接入

在 Host 设置的 `workers` 中登记已加载的根会话预设。每项提供 `type`、`preset`，以及可选的 `description`、`enabled`（默认开启）、`taskTodo`（默认关闭）。停用目录项会保留既有会话和工作区。重开同一预设后可继续派发。

新派发省略 `type` 时使用内置 `common`，复用时沿用持久绑定。派发验证目录、会话记录和实际挂载的预设。专用业务工具可使用 Core `ask` 提问，也可登记待 Lead 呈现的制品。[制品登记与确认协议](docs/board-api.md#受管制品的交付动作)。

## 本地开发

`pnpm install` 后运行 `pnpm typecheck`、`pnpm test` 和 `pnpm pack:dist`。Web 验收复用 DSH Web、插件的生产看板与设置入口，可使用独立 profile 和确定性模型回包。[验收步骤](docs/deployment.md#web-验收)。

编排存储为 `~/.dsh/storages/orchestrator/` 下的 domain v3，采用 per-record 布局，分别存储子会话、任务和日程。旧 v3 的问题、答案和卡片继续可读。完整会话由 DSH Session 持久化。升级前按部署文档备份。
