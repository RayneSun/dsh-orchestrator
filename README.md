# DSH Orchestrator

DSH 主控助理编排插件，也是一个开箱即用的个人助理能力包。Lead 主会话只负责理解需求、维护路由卡、派发任务和转述结果；持久子会话保存完整执行上下文，每次派发对应一条 TaskRun。

当前版本 **0.3.25-alpha.15**，包名为 **`@cmjt/dsh-orchestrator`**。与 `dsh-interaction-core@0.1.8` 成对部署。现有 domain v3 的会话、任务和日程继续读取，旧问题与卡片按只读历史展示。[完整接口](docs/board-api.md)

## 预设

- `may-orchestrator-lead` 使用固定继承工具 allowlist，自身安装 `orchestrator_dispatch`、`orchestrator_get` 和 Core 的 `request_user_input`。派发与路由查询仅在当前主控根预设可用，切换预设后自动撤销。文档修改、命令和技能使用交给 Worker。
- `may-orchestrator-worker` 是与主会话同级的根会话，保留原生日程、工作区工具、子智能体和后台任务。通用提问使用 Core `request_user_input`，专用业务工具可直接调用 Core `ask`。

内置及目录登记的 Worker 预设在独立使用和受管派发时装配 Core `create_ui`，通过 `skill` 加载同一份 `genui` 说明。当前 Core 提供的「生成式 UI」一节随工具和 Skill 一起生效，并在能力撤回时从后续推理移除。使用独立技能目录的预设自行装配 GenUI，同时管理自己的工具白名单。

每次派发传递用户需求和验收点。独立工作区由运行时绑定。下列专项工具仅向 Lead 派发的受管轮次开放。

- `task_running`：进行中上报，可带 `header`（最多 8 个字的状态标题）与 `progressNote`（一句话进展）
- `task_completed`：终态，必带 `result`，可附 `create_ui` 返回的 `uiRef` 和关键文件 `artifacts`。成功落盘后请求结束本轮。
- `task_failed`：终态，必带 `error`，系统阻碍另加 `reasonCode`。成功落盘后请求结束本轮。
- `task_todo`：**用户待办/日程**维护（需要用户本人推进的事），由 Worker 目录控制是否启用，内置 common 默认启用。新的放 `create`（title 必填，可加 startAt/endAt / remindAt / priority / links / attachments / contacts / location / remark），改的放 `update`（抄 id 标 done 或 cancelled 作废）；日程主会话 scope 独立成表，`conversationId` 归属回链，代办/修改都派回所属子会话处理。看板会话卡片上以日程框展示、用户可画勾。

- `input_required` 只表示需要用户回复/选择，或需要用户接管浏览器、系统安全界面。
- `failed` 既表示普通失败，也表示权限、配置、依赖、网络、资源、运行时等系统阻碍；系统阻碍用 `reasonCode` 标记，便于重派。
- Worker 主动上报 `failed` 时只结束本次任务，持久子会话仍可复用；只有子会话启动/崩溃等 Host 级致命错误才会让 Conversation 进入 failed。
- 安装 bundle 后，新会话自动使用 `may-orchestrator-lead` 预设，不需要手动修改模型或 DSH 配置文件；用户仍可在 DSH 界面主动切换其他预设。

## 个人助理能力包

Web 部署使用以下能力：

- `dsh-interaction-core@0.1.8`：独立安装的同伴插件，负责问答、媒体、GenUI 和只读展示授权。
- `@fullcalendar/react@7.1.5`：日程页的 Breezy / Indigo 月历与跨天色条布局；React 运行时使用宿主，日历与样式内联进 client bundle。

内置 common 使用 `danger-full-access`，Lead 文件工具继续遵守会话沙箱。Lead 的固定清单只限制继承工具，第三方在会话作用域直接注册的能力由宿主控制。

## Worker 目录（Alpha）

`orchestrator_dispatch.type` 省略时，新建使用内置 `common`，复用沿用当前绑定。Conversation 保存 `type` 和 `preset`。既有 domain v3 的 `general` 和缺字段记录按 `common` 读取。

在插件 Host 配置的 `workers` 数组登记已加载的专用根会话预设。每项提供 `type`、`preset`，可选 `description`、`enabled`（默认开启）和 `taskTodo`（专用 Worker 默认关闭）。失效、停用、冲突或已改绑的预设拒绝派发。专用 Worker 沿用自己预设的 persona、模型和权限。

临时停用 Worker 目录项会保留已有会话和工作区。同一预设重新启用后，可继续沿用原会话派发。

专项工具和单独的使用提示词随可信的 Lead 派发轮次一起开放。提示词逐项对应当前可用工具，轮次切换时移除失效的提示词。独立会话、手工追加和原生定时触发按 Worker 预设直接运行。Lead 在每次推理前刷新宿主当前可用的预设目录。

## 通用执行能力模块

「通用执行」采用固定的内置工具白名单，包含文件、命令、联网、后台任务、子智能体、原生日程，以及 Core 的 `request_user_input`、`create_ui` 和 `genui` Skill。想在通用执行里使用已安装插件或工作区里的额外工具和 Skill，可在「插件 → 内置插件配置 → 任务编排 → 通用执行能力模块」添加模块。

每个模块有唯一 ID、描述、工具名单、Skill 名单和启用开关。名单用换行或逗号分隔。编辑已有模块时会带出已保存的内容，点击本区的「保存模块」提交修改。保存后，所有启用模块的名单取并集，已有通用执行会话从后续推理采用新配置。关闭模块并保存会撤回它独有的工具和 Skill，并从该会话的模型上下文移除已停用的 Skill 指令。专用工作流预设由自己的能力策略管理。

「保存模块」单独提交模块，默认模型和结果通知使用下方的「保存」。启用模块时检查工具来源，保存已启用的模块时只检查新增工具。缺失项会列在设置页，并保留草稿供修改。Skill 按当前工作区和预设可用的目录解析。

例如，PPT 插件将 `create_ppt_project` 和 `export_deck` 注册到标准模式后，可在 `ppt-workflow` 模块按需填写这些工具和配套 Skill，无需在通用执行预设重复声明。仅在 PPT 专用预设中注册的现有工具仍由该预设使用。依赖标准模式自身轮次条件的工具需要插件提供适用于 Worker 的入口。

## 工作方式

- Lead 的 required runtime context 中提供实时 roster 与 Worker 类型和能力索引；固定系统提示不随工作流状态变化。roster 包含 conversationId、类型、状态和创建/更新时间，按“一事一会”拆分与对号：同一事项的追问、改单、继续推进复用原 Conversation；只是“同类”的两件事（两个不同提醒、两次不同购物、两个不相关查询）分别新建子会话。用户指代的历史任务（如“上周那个”）按主题与时间对号。
- `orchestrator_dispatch` 新建 Conversation，或向已有持久子会话排队新 TaskRun。改动活动任务时，Host 串行记录旧任务中断和新任务绑定，撤销旧执行，再把新需求排入同一个子会话。
- 用户在子会话中手动停止执行时，活动任务进入 `interrupted`（非失败），工作流回到 idle，并向主会话投递中断通知：Lead 据此简短告知用户并询问继续、改需求还是放弃，答复仍复用同一工作流。
- 通用执行使用完整的独立提示词，保留 AGENTS、工作目录与会话权限等内置上下文。扩展工作流说明随获准的 Skill 加载。
- Lead 派发的 Worker 通过 Core 提问时，原工具步骤与看板共用同一个请求。首份有效答案恢复原调用，看板只关闭该请求的弹框。Lead 自己的提问在 Lead 会话显示。
- Worker 多步骤任务继续使用内置 `todo_write`；Host 监听子会话的 `todo/write` 事件（约 350ms 合并）并自动同步到 TaskRun 的步骤进度，任务看板会实时显示 `✓/▶/○` 与 `已完成/总数`。Worker 不需要为每个 todo 变化调用状态上报，todo 全完成也不会自动结束任务，终态仍以 `task_completed`/`task_failed` 为准。
- 新建 Worker 会在当前主工作区下获得独立工作目录：派发时必须提供 `workspaceName`（英文小写短横线 slug，如 `daily-news`，正则 `^[a-z0-9][a-z0-9-]{0,79}$`；同名冲突自动递增 `-2`、`-3`）。复用已有子会话时继续使用原目录，无需再传。
- `dispatch` 一律后台派发，不阻塞主对话；需要了解进展时由 Lead 主动调用 `orchestrator_get` 查询。静默后台任务可设 `silent: true`：终态（含失败）完全不向主会话投递，Lead 不跟进，看板仍显示状态并带“静默”徽标。
- 完成、失败或被用户手动停止后通过持久 outbox 唤醒 Lead；`input_required` 由看板 + 子会话双入口问题卡承载，不唤醒主会话；改单接管和普通重启中断的旧任务不产生通知。
- **Worker 默认模型（设置页）**：在「任务编排」中可从 DSH 实时模型目录选择 provider/model ID 与推理强度；默认留空并继承主会话。仅适用于内置 common；已有 common 保持原模型，目录明确标记原模型失效时才按“默认设置 → Lead 当前选择 → 全局默认”重选，不重建会话。
- **终态投递开关（设置页）**：插件 → 内置插件配置 → 任务编排，可按状态（completed / failed / interrupted）勾选是否向主会话投递终态消息；默认全部开启。input_required 不参与投递（问题卡只在看板 + 子会话渲染）。改动即时生效。投递只决定“消息是否唤醒主会话回应”：上报的状态与进展总是持久化，roster 与看板照常实时更新——这与 `silent` 的分界一致（silent 是整个会话不投，开关是按状态不投）。关闭期间产生的终态不补投。
- Lead 依据 Worker 的 `task.result` 转述结果，保留包含 `uiRef` 的围栏。`task.artifacts` 路径自动带工作区前缀，供 `present` 交付制品。
- 原生定时任务仍由 Worker 的 schedule 工具创建和触发。Host 将派发中创建的 schedule 关联到本次 Task，定时轮次衍生的 schedule 只关联可唯一定位的来源 Task。定时触发独立执行，并在 Worker 会话报告结果。原生活动 schedule 仍驱动任务和会话的时钟徽标。
- 等待用户作答期间，手动停止、改单、工具取消和服务卸载会清理等待；已取消请求晚到的答案不会答入后续提问。
- 重启后恢复看板；普通未完成任务（queued / running / input_required）标记 interrupted，工作流回 idle；无法确认持久化状态时标记 failed 并带 runtime 原因；未投递的后台终态会重试唤醒 Lead。
- 日程变更整批完成归属和时间一致性校验后才开始写入，校验失败不写入任何日程；存储没有跨记录事务，I/O 失败仍可能部分落盘。

## Web 看板

在主会话 header 点击“任务看板”。右侧栏按子会话展示：

- **会话卡片**：状态徽标、静默 / 定时 / dsh-ui 卡片徽标、独立工作区名、任务时间线；支持折叠；折叠态保留问题卡与日程，运行中的会话高亮并带柔光扫过动效。任务新进入待操作时，看板未展开会自动打开并高亮目标会话与任务；已经查看看板时只高亮，不重复聚焦。completed 任务可展开查看 Core 展示卡。每轮任务脚注自动展示实际传入模型与上游返回模型（路由不一致时合并显示），不增加 Worker 上报负担。看板提供**会话 / 日程**双页签：日程页使用 FullCalendar Breezy 月历（周一起始、P0–P3 优先级色条、跨天连续展示与跨周续接、过期未完成置顶）；无 startAt 的待办集中在底部“未安排”分组，按优先级与创建时间排序，停留在日程页时任务更新会在会话页签亮起未读点，切回即清除。
- **用户日程框**：位于工作区行上方、折叠也显示；用户可画勾/取消（经 `setScheduleStatus` 持久化并让子会话在后续派发/工具结果中知情），已完成灰显划线保留，Worker 作废的日程带"已作废"胶囊不可勾；每条日程带优先级胶囊（P0 红 / P1 橙 / P2 黄 / P3 绿，默认 P3），时间窗/提醒时间渲染为胶囊（`remindAt` 是供 App 使用的元数据，本插件不据此发到点通知），点击日程行展开详情（备注/链接/附件/联系人/地点）。
- **任务框**：把多轮任务圈起来，默认只显示最新一轮，可展开全部。任务行含状态徽标、精简主题、实时步骤进度（✓/● 框选清单）、加粗 `header` + 一句话进展（运行中带扫光动效）、创建时间与实时耗时；“展开详情”含完整结果/错误、作答留痕、可点击打开的制品文件与同步状态。
- 点击“打开子会话”可查看完整子会话（Worker 是与主会话同级的一等会话）。除日程画勾和问题卡作答外看板只读。

会话页与日程页共用日程行，两页都显示 P0–P3 优先级胶囊。

## 分发安装

要求接收方已安装 DSH `0.2.2-rc.1` 或更高版本，并且使用 Web profile。

备份当前 Web profile 和编排存储。若旧 GenUI 已独立安装，先从该 profile 移除，避免重复处理 `dsh-ui`。使用同版验收过的两个 tgz，路径必须为绝对路径。

```sh
dsh plugin --profile web add /absolute/path/to/dsh-interaction-core-0.1.8.tgz
dsh plugin --profile web add /absolute/path/to/cmjt-dsh-orchestrator-0.3.25-alpha.15.tgz
```

重新生成分发包：

```sh
pnpm install
pnpm pack:dist
```

Orchestrator tarball 包含 `lib/`、`cordis.patch.yml`、文档、许可和包元数据。

## 本地开发

```sh
pnpm install
pnpm build
pnpm test
pnpm typecheck
pnpm verify:packaging
pnpm pack:dry
```

正式构建分发包后安装到本地 Web profile（必须使用 tgz 绝对路径，覆盖安装先 remove）：

```sh
dsh plugin --profile web remove @cmjt/dsh-orchestrator
dsh plugin --profile web add /absolute/path/to/cmjt-dsh-orchestrator-0.3.25-alpha.15.tgz
```

移除：

```sh
dsh plugin --profile web remove @cmjt/dsh-orchestrator
```

本机启动使用指定脚本，并通过 `start_new_session` 脱离命令会话；普通前台调用或 `nohup` 可能被回收：

```sh
uv run --no-project --python /usr/bin/python3 python -c 'import subprocess; subprocess.Popen(["/Users/lixuchuan/work/harness/start-dsh-web.sh", "--no-open"], start_new_session=True, stdin=subprocess.DEVNULL, stdout=open("/private/tmp/dsh-web.log", "ab"), stderr=subprocess.STDOUT)'
```

## 存储

插件使用 `storageDomain` 的 `orchestrator` v3 domain，采用 per-record 布局，位于 `~/.dsh/storages/orchestrator/`，包含 `conversations`、`tasks`、`schedules` 三张表。完整子会话 transcript 仍由 DSH Session 持久化保存，插件保存路由摘要、任务状态和日程。
