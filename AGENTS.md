# AGENTS.md — Navi 开发指引

面向接管本仓库的 AI 编码助手。读完本文件再动手。版本以 [package.json](package.json) 为准，文档入口见 [README.md](README.md)。

## 项目是什么

`@cmjt/dsh-orchestrator` 是 DSH 的编排插件，开发与验收基线为 DSH `0.3.0-rc.3`。支持范围见 `package.json` 的 `engines.dsh`。在同一 profile 安装并启用必需的配套插件 `@cmjt/dsh-interaction-core@^0.3.0`。

- **Lead**（司南，预设 `may-orchestrator-lead`）：理解需求、路由、派发、转发结果。继承工具使用 `capabilities.ts` 生成的封闭 allow。完整 persona 排除普通系统提示段，自身挂载编排和 Core 提问工具。
- **Worker**（持久**根会话**，预设 `may-orchestrator-worker`）：执行任务。由 `agents.create` 创建，与主会话同为一等会话，可使用原生日程。通用执行采用内置与启用模块的工具和 Skill 白名单，问答及展示由 Interaction Core 提供。专用 Worker 依自己的预设装配。
- 两层领域模型：**Conversation**（持久子会话/工作流）1—N **TaskRun**（一次派发）。
- 技术栈：pnpm + TypeScript + Cordis + Zod + tsdown + vitest。构建入口包括主插件、client、typert host/remote 和通用执行的 worker-runtime。

底层 agents.create 不会仅凭 meta.agentPreset 装载预设：创建 Worker 时须通过 setup 调用 agentPresets.mount，否则 bash/read/write 等预设工具不会进入模型可见清单。冷恢复由平台 sessionController 装载。

## 本机环境与硬性约束

- 3080 验收位于 Apple container `dsh-orchestrator-dev`，CLI 为 `/usr/local/bin/dsh`，Web profile 为 `/root/.dsh/profiles/web`。先核对 `dsh --version` 与 `node --version`。运行时位置及回滚见[部署与回滚](docs/deployment.md)。保留宿主机 GUI 不动。
- 容器内 Web 重启使用本机脚本 `scripts/start-dsh-web-container.sh --restart`。将 Core 与 Orchestrator 的已验收归档装进同一个 profile。
- 执行权限遵循当前环境；无需额外审批时直接操作。GitHub 访问不稳定，push/release 失败时按用户约定请求开代理。
- pnpm 供应链校验在沙箱无网时会挂起：typecheck/test/build 直接用 `./node_modules/.bin/tsc|vitest|tsdown`；`pnpm install` 使用 `CI=true npm_config_cache=/private/tmp/dsh-orchestrator-npm-cache`，改 manifest 后加 `--no-frozen-lockfile`。
- `npm pack`/缓存写 `~/.npm` 会 EPERM，必须：`export npm_config_cache=/private/tmp/dsh-orchestrator-npm-cache`。
- 插件安装到 profile 必须用 **tgz 绝对路径**（相对路径会被 pnpm 误判为 GitHub 简写）；先 remove 再 add，仅重启不会更新 bundle。

## 正式发包

1. 同步远端 `main`，核对上一正式版、远端标签、GitHub Release 和 Moma 私库。确认新版本后，在 `main` 更新版本、相关文档和发布说明。
2. 扫描待提交代码和入包文件中的凭据、本地配置及运行日志。按下方命令检查。互不依赖的检查并行，同一快照的检查只跑一次。
3. 从 `main` 构建并正式打包一次，归档放在项目根目录 `dist/`。记录 tgz 绝对路径和摘要。提交发布版本，在该提交创建 `v<version>` 标签，只推送 `main` 和本次标签。保留历史版本。
4. 用同一份 tgz 并行发布 GitHub Release 和 Moma 私库。GitHub Release 上传构建后的 tgz 和项目需要的附加资产。私库执行 `npm publish <tgz绝对路径> --registry http://moma.hq.cmcc/moma-harness/npm/`。
5. 核对远端标签、GitHub Release 资产和私库中的精确版本。渠道提供摘要时，用元数据对照指纹。任一渠道失败，保留原始 tgz，只补发缺失渠道。清理本地旧包前确认它未被运行环境或回滚引用。3080 部署单独执行。
6. 每个项目双渠道验证通过后，报告版本、提交和两个发布链接，并单独给用户**一句可直接发群的更新说明**。写明项目名、版本和最重要的用户可见变化，用一句话说完。

私库元数据中的 `dist.tarball` 当前缺少路径前缀。下载和校验时使用完整归档地址 `http://moma.hq.cmcc/moma-harness/npm/<包全名>/-/<无 scope 的包名>-<版本>.tgz`。

### 本项目检查

- 日常开发分支为 `main`。GitHub Release 附 `docs/board-api.md`。3080 操作见[部署与回滚](docs/deployment.md)。
- 下列命令覆盖两套 TypeScript 检查、全量测试、构建、包清单和正式打包。

```sh
./node_modules/.bin/tsc -p tsconfig.json --noEmit
./node_modules/.bin/tsc -p tsconfig.client.json --noEmit
./node_modules/.bin/vitest run
./node_modules/.bin/tsdown
export npm_config_cache=/private/tmp/dsh-orchestrator-npm-cache
node scripts/verify-packaging.mjs
npm pack --pack-destination dist
```

## 当前平台要点（DSH 0.3）

- **prompt 严格插值**：persona suffix 只注册 `provider`/`model` 变量，`{{cwd}}` 等未注册变量直接抛 `unknown prompt variable`（曾导致 Worker 启动即崩）。不要在 persona/suffix 里手写模板变量。
- **cwd 自动注入**：平台 `dsh-working-directory` 给每个会话注入 `Current working directory: <path>` 上下文（dsh-base 默认加载），无需也不许在提示词里重复声明工作目录。
- **Zod** 固定为 4.4.3。`pnpm-workspace.yaml` 中的 override 让本插件与宿主存储契约使用一致的类型。
- **根会话能力**：schedule（dsh-tool-schedule）、session-query 等只对 depth-0 会话开放；Worker 根会话化后可用。ralph/workflow 等新编排工具已被 Worker 黑名单覆盖。
- **systemPrompt section/variable API**：Lead persona 使用 `complete:true/includeRuntimeContext:false`。roster 和能力描述使用 `context({required:true,interpolate:false})`。Worker 使用 scoped section 过滤运行时提示。`ctx.systemPrompt.variable()` 仅 agent scope 可用。
- **权限预设**：`ctx.permissionPresets.set(session, 'danger-full-access')` 按会话同时切换沙箱模式与审批策略（durable，log-only 事件，重复调用 no-op）；预设表在 dsh-base cordis.patch.yml（read-only / workspace-write / danger-full-access）。
- **concludeTurn**：工具 execute 第二参 `ToolRunContext.concludeTurn()` 给成功结果打 `concludesTurn` 标记，dsh-agent-loop 提交该结果批次后直接结束本轮，不再发起下一次推理；失败结果永远不带标记（模型可重试）。
- **历史提示清理**：`agent/pre-step` 发出时步骤尚未打开。`src/session-history.ts` 等待匹配的 `step/start` 提交后才追加用于清理的 `system/message`。未进入步骤或取消的轮次不写清理事件。
- `.npmrc` 的 `verify-deps-before-run=false`：防止 pnpm 在 CI 环境下误判依赖过期而清空 node_modules。

## 架构要点（改代码前必读）

### 模块职责

| 模块 | 职责 |
|---|---|
| `types.ts` / `schedule-time.ts` | Zod 数据契约 / 日程时间解析及一致性；types 保留时间函数重导出 |
| `native-schedules.ts` | 结构化日程结果及单条、批量定时消息来源解析 |
| `model-info.ts` | DSH assistant message 模型元数据提取、Task 合并与看板展示名计算 |
| `state-machine.ts` | 状态迁移、活动与终态判定、投递开关。等待输入和暂停均未结算 |
| `service.ts` / `interaction.ts` | 宿主协调与 Interaction Core 桥接 |
| `schedule-changes.ts` | 日程整批规划、归属及合并校验，不执行持久化 |
| `tool-parameters.ts` / `remote.ts` / `host-contracts.ts` | 模型参数 DSL / 看板 RPC 契约 / 宿主结构接口；service 保留 DSL 重导出 |
| `messages.ts` / `presets.ts` / `capabilities.ts` / `lead-policy.ts` / `worker-policy.ts` | 提示词、预设、Lead 能力表与工具策略 |
| `workers/catalog.ts` / `workers/execution.ts` / `workers/tools.ts` | Worker 目录 / 派发消息与原生轮次、调用绑定 / 专项工具注册与门控 |
| `workers/bundle-modules.ts` / `workers/standard-capabilities.ts` / `workers/module-context.ts` | 随包 YAML 发现 / Standard 工具装配与撤回 / 按本轮工具与 Skill 装配提示词 |
| `storage.ts` / `workspaces.ts` | 存储域与子工作区路径 |
| `archive.ts` / `weekly-maintenance.ts` | 归档工具、断舍离候选与轮次权限 / 白日梦和断舍离的原生周任务登记 |
| `memory/` | 内置长期记忆、Markdown 读取、旧目录迁移、三种预设的记忆装配与宿主目录授权 |
| `client/Board.tsx` | 会话与日程页签、数据刷新和回调协调 |
| `client/task-attention.ts` | 共享快照订阅；新派发、当前轮新增待答或进入暂停时只在右栏空闲时唤起看板 |
| `client/Board.tsx` / `client/board/` | 会话列表、共享问题视图、快照投影、最新任务与资源操作 |
| `client/schedule-list.tsx` / `schedule-pane.tsx` | 两页共用日程行 / FullCalendar Breezy 月历、选中日与未安排分组 |
| `client/schedule-calendar.ts` / `schedule-ordering.ts` / `tsdown.config.ts` | 月历事件与包含式尾日适配 / 日程排序 / 主题 CSS 构建期内联 |

### 状态机（src/types.ts + src/state-machine.ts）

- 新建 Conversation 必须在主会话 cwd 下创建唯一子目录（同名冲突递增 `-N` 后缀），`meta.cwd` 写入 session header，冷恢复后不变；复用 Conversation 不换目录。新建派发必须提供 `workspaceName`（`workspaceNameSchema` 强制英文小写 slug），经 `src/workspaces.ts` 清洗后落盘。
- Task 状态：`queued / running / input_required / paused / completed / failed / interrupted`（Worker 只主动上报 running/completed/failed）。
  - `paused`：业务工具完成交接并正常结束本轮。保留活动任务，等待用户在原来的子会话中发送消息。重启保留，暂停不回投。
  - `input_required`：只表示 Worker 需要用户补充信息/选择，或需要用户接管浏览器、系统安全界面；由 Core 待答请求投影 `pendingRequests`。
  - `failed`：普通失败与系统阻碍统一；系统阻碍用顶层 `reasonCode`（permission_denied/configuration/dependency/network/resource/runtime）标记。
  - `interrupted`：被改单接管或用户手动停止。改单接管不投递；用户手动停止需要投递一条非失败通知，工作流回 `idle` 可继续派发。
  - 只有 `completed / failed / interrupted` 允许带 delivery；interrupted 是否挂起由具体路径决定（`terminalTaskStatuses`）。Worker 主动 failed 后 Conversation 回 idle；只有 Host 级致命错误（如子会话启动失败/持久化记录缺失）才额外 failConversation。
- Conversation 状态：`provisioning / running / idle / input_required / paused / failed`。
- 终态投递（delivery outbox）由状态机在迁移时统一挂起，**不要**在创建任务或别处预挂 `delivery: pending`（否则看板对运行中任务误报"同步中"）。
- **终态投递开关**：`OrchestratorService.static Config`（schemastery）声明 3 个 volatile 布尔（deliverOnCompleted/Failed/Interrupted，默认全部 true；input_required 恒不投递，无对应开关或死字段）。volatile 改动经 loader `_commitVolatile` 即时生效、不重启 fiber；服务构造器第二参数接收 volatile 引用（`.get()` 实时读）。判定收敛在纯函数 `deliveryEnabledFor(toggles, status)` 与 `gateTaskDelivery(task, toggles)`（state-machine.ts），挂接点：reportFromWorker 两处 transitionTask 后、onWorkerTurnEnd（manual_stop/failed）、failLaunch、deliverPendingTask 兜底（关闭时清掉存量 pending，不补投）。语义分界：开关只影响"消息是否回投主会话"，上报的状态与进展总是持久化并更新 roster/看板——silent 是整会话不投，开关是按状态不投。
- **Worker 默认模型**：Config 另有 volatile `workerProvider/workerModel/workerReasoningEffort`（空串=未设置）；设置卡片从 `remote.session.modelCatalog()` 渲染模型与推理强度下拉框。新 common Worker 优先使用目录中可用的默认设置，否则沿用 Lead pending → 最近请求头 → 全局默认；旧 common Worker 仅在原模型明确不在目录时通过 `agent.model.current()/select()` 检查/重选，目录查询失败不乱切换，也不重建会话。
- **设置页（客户端）**：`src/client/settings-card.tsx` 注册 `plugins.item` 槽，入口为插件 → 内置插件配置 → 司南(Navi)。设置命名空间为 `may-dsh-orchestrator`。随包模块默认启用所有已声明的配套。现有配套的开关立即保存，字段编辑单独暂存，二者都用版本校验合并当前配置。默认模型和通知共用单独的设置表单。`@deepseek-ai/dsh-client-ui-primitives` 和 `dsh-client-store` 由 ModuleLoader 提供，`dsh.client.immediately: true` 保证插件管理页打开时槽位已注册。
- 状态修改走 `service.serialize()` 串行链。改单依次写入后继 Task、旧 Task 和 Conversation 的 `activeTaskId`，随后撤销旧执行并注入新需求。可恢复写入失败时补偿已写的 Task。三笔写入分属不同记录，进程崩溃由启动恢复处理。

### Worker 会话生命周期（根会话，0.3.2 起）

- 创建：`agents.withoutInitiator` + `agents.create({sessionId, meta:{cwd, agentPreset: binding.preset}})`；随后 `sessionTitle.rename` 显式命名为任务主题（自动标题只响应真人消息）。
- 投递：`sessionController.resolveAgent` 恢复冷会话 → `agent.followup(message)`（source.kind='orchestrator'）→ `sessions.flush` 确认落盘后才算投递成功（与 dsh-schedule 的提醒投递同一机制）。
- 中断：`agent.cancel({kind:'parent'})`（fire-and-return，单独 try/catch，失败不拖垮新任务）。
- 完成驱动：监听子会话 `turn/end`。`classifyWorkerTurnEnd`：`aborted.reason.kind=user` → 用户手动停止（interrupted + 投递非失败通知）；`kind=parent` → 改单中断。已开始跟踪但无终态上报的任务按失败处理。
- 等待管理由 Core 负责。同一个请求在 Worker 和看板接受首份有效答案。新待答自动展开侧边栏，用户从看板点击问题后打开答题框。旧执行撤销后拒绝迟到答复。重启时 queued/running/input_required 任务恢复为 interrupted，Conversation 回 idle。
- 暂停使用 Core `orchestrator.task.paused@1`，由 Host 核对当前根调用、成功交接回执和正常轮次结束。合格真人消息恢复原暂停任务，入轮后提交 running，首轮推理等待提交。通用子会话在上一任务结算后的真人续聊先绑定轮次，收到首条有效状态上报才创建静默 Task。普通对话和独立待办更新沿用原任务卡。同批有效派发优先绑定其任务。

### 改单（同一工作流补充/修改需求）时序

`provisionDispatch` 复用分支（src/service.ts）：

1. 校验 Lead 归属及 Worker 类型、持久 preset 与实际装配。串行写入后继任务、旧任务中断和 Conversation。
2. 撤销旧派发的运行代次与原生调用等待，从 inbox 移除旧派发消息，再用 `cancel({kind:'parent'}, {keepInbox:true})` 取消当前轮次。真人消息与原生日程仍可进入后续轮次。
3. 按消息 ID 登记新派发，使用 `followup` 进入同一会话。通过 RC1 的 inbox claim 和实际进入的 `user/message` 对应到 `turn`。
4. 结算按已绑定的 Task 和轮次执行。旧上报、旧答案、旧 `turn/end` 无法结算新任务。终态以代次和报告指纹幂等提交，Task 落盘而 Conversation 写失败时重试补齐聚合。

### Worker 目录

- `workers/catalog.ts` 内置 `common` 并读取 Host 配置 `workers`。专用条目依赖已加载的根会话 preset，拒绝停用、损坏、冲突或重新绑定的条目。
- `orchestrator_dispatch.type` 新建省略默认为 common，复用省略沿用持久绑定。domain v3 的 `mode: general` 或缺字段记录归一到 common。保留未知类型用于历史读取和恢复诊断。
- `agentPresets.mount` 和 header 取同一个持久 preset。专用 Worker 使用自己的 persona、模型和权限。已装配的 header 和 live preset 均需匹配。Jev 后续可在 Lead 的真人消息首次推理前复用 `conversationCandidates`。
- 冷恢复先校验持久绑定。有效绑定即使暂时停用也照常恢复历史任务，重新启用同一预设后可复用原会话。实际派发仍要求目录项启用、宿主预设可用。
- 专用预设可调用宿主服务校验当前派发消息、工作区和实际解析出的受管上报工具。专用 Worker 没有模型选择时沿用 Lead 当前模型。
- 司南创建的通用子会话在会话作用域注册上报工具和「任务上报」指令。专用 Worker 在 `agent/inbox/claimed` 认领受管轮次时注册，结束、取消和改单时撤回。执行入口重验消息、轮次、根调用和原生令牌。`task_todo` 在受管通用子会话默认提供，专用条目用 `taskTodo: true` 开启。Lead 每次推理前从宿主读取可派发的预设目录。
- Lead 和 common 使用 Core `request_user_input`。专用 Worker 可直接调用 Core `ask`。Core 待答和结果引用均以宿主确认的工具与受管执行归属为准。
- 通用执行在独立及受管轮次都装配 Core 的 `genui`、`create_ui` 和 `request_user_input`。GenUI 提示词由启用的模块配套注入。预设内原生 `skill` 使用隔离后的 Skill 注册表。专用预设自管 Skill 时，由其装配 GenUI。

### 工具权限

- Lead：`capabilities.ts` 同时生成 preset 插件行与继承 allow：read/read_image、glob/grep、web_search/web_fetch、present。tool-fs 自带原生 write/edit 定义，仅长期记忆启用时向 Lead 暴露，并在执行时限定实际文件属于记忆目录；applyPatch 关闭。长期记忆或 Lead 配套启用了 Skill 时开放原生 `skill` 工具，由 DSH 在独立消息里发布白名单目录。不挂 todo、AGENTS 或命令执行插件。自身 scope 的 orchestrator_dispatch/get/archive 与 Core request_user_input 由 Lead 作用域注册。
- `orchestrator_dispatch`、`orchestrator_get` 和 `orchestrator_archive` 校验当前实际挂载的主控根预设。切出主控时卸载 Lead 注册和继承策略，旧工具引用在执行时也会拒绝。
- 策略装配：先关推理闸门并装空 allow，再清理旧注册；有界重试安装新 allow 后释放临时掩码。必需首方工具缺失不能静默求交：日志说明后退化 allow:[]（仅自身路由/提问）；空 allow 失败阻止请求。Lead 不监听 tools/change；重装按会话串行，agent 退出及插件卸载清理注册。
- complete 只取代普通 section；optional context 被抑制、required context（含 cwd）保留。第三方直接改消息或在 agent 自身 scope 注册工具仍不受继承掩码控制；不修改第三方 bundle，不宣称完整隔离。
- 通用执行：`capabilities.ts` 同时定义内置工具挂载和默认白名单。`capabilityModules` 保存模块 YAML 和本地启用角色，`name` 使用插件名格式，`targets.lead` / `targets.worker` 分别定义工具、Skill 和 Markdown 上下文。旧 `workerModules` 在首次保存前映射到 Worker。两边复用 Standard 能力接入和会话作用域的模块上下文装配；本步实际准入的工具和 Skill 决定配套说明是否出现。预设切换、后装工具及配置变更均需回归。
- 通用执行使用完整独立 persona，`workers/common-policy.ts` 保留获准的运行时上下文并撤回失效的历史 Skill 指令。`workers/preset-runtime.ts` 装配原生执行器和过滤后的 Skill 服务。`workers/standard-capabilities.ts` 保存预设作用域键用于同步配置更新，工具准入与执行核对当前来源，已打开的 Worker 不长期持有 Standard 预设。专用 Worker 沿用自身工具策略及 `worker-policy.ts` 的编排与旧问答限制。
- orchestrator 不再捆绑 BrowserSkill、Computer Use 或 QQ 邮箱，Lead 也不保留对应的工具名/前缀遮蔽与 QQ 邮箱提示段抑制。不维护宿主全量工具基线或陌生名称告警；新增允许能力只改能力表并验证真实插件注册。
- 会话权限：无显式沙箱选择的受管 common Worker 在 configureWorker 时切 `danger-full-access`（沙箱全开放+审批 never）：后台无人值守，默认 workspace-write+ask 会把敏感操作永远卡在审批上；Lead 保持默认。**注意**：cordis 4 的 context proxy 对未 inject 的服务属性访问直接抛错（cannot get property without inject），permissionPresets/schedule 这类不在 static inject 里的可选服务必须用 `ctx.get(name)` 访问，否则 silently 失效（权限切换曾因此从未生效，定时标记同步同因）。

### 子会话归档

- 主动归档仅限用户明确放弃整个事项或要求清理。看板 `archiveConversation` 校验确认时的会话版本。归档先记录 `archivedAt` 和 `archivePending`，调用宿主原生归档，再收尾未完成任务及待投递结果。重启以原生归档记录核对未完成的写入。归档后不得派发、恢复、再投递或列入候选。
- 「断舍离」独立复用原生每周维护会话，提示词在 `prompts/declutter.md`，与 `prompts/daydream.md` 并列。仅按末次任务 `endedAt` 判断是否超过 `forgetDay`（默认 15 天），不探测置顶。定时任务、未结束任务、未完成待办和待投递结果受保护。自动归档必须二次检查候选和版本，不能强停。

### 定时任务

- Worker 预设挂载 `dsh-tool-schedule`（`schedule_list`、`schedule_view`、`schedule_create`、`schedule_edit`）。提醒绑定 Worker 会话，到点作为新消息发回该会话。
- Host 用 `tools/result` 的结构化 `schedule_create` 结果和根调用关联任务，定时轮次在来源可唯一定位时关联。活动日程由 `schedule.catalog()` 按目标会话归组。保留 `scheduleIds` 和历史 `lastScheduleId` 读取。
- 定时轮次在 Worker 会话执行和反馈。单条与批量日程都不生成新的 Task 结算。创建定时任务的派发轮次仍应提交自己的终态。
- `schedule/changed` 和 Worker `turn/end` 触发活动日程核对（500ms 防抖）。Conversation 依据会话原生活动日程，Task 依据自身关联 ID 与活动 ID 的交集，投影 `hasActiveSchedule`。

### 给模型的输入输出要精简（产品要求）

- dispatch 的 `prompt` 尽量保留用户原文，只补充执行所需且已确认的信息。cwd 由平台注入，禁止重复工作目录/路径声明，禁止粘贴内部 ID。
- dispatch 返回给 Lead 的只需 `conversationId`（后续复用）；不要返回 taskId/childSessionId。
- list/get 的输出做投影（leadTools/listWorkflows），不要把整条数据库记录给模型。
- roster required context 每工作流一行（含 Worker 类型）：会话 ID/状态/标题 + 当前或最近需求、任务状态与进展/结果 + 更新时间和日程摘要；动态文本每次渲染实时读取任务记录，不使用 outline 主题链。看板（Board.tsx）可以展示更多内部字段，但不要在主会话输出内部概念。
- 固定提示词在 `prompts/lead.md` 和 `prompts/worker.md`。`messages.ts` 的 `workerPrompt` 追加任务上报附言，`revisionPrompt` 复用同一正文。`workers/tools.ts` 按本轮实际可用工具装配「任务上报」及待办小节。

### Lead 行为约束（prompts/lead.md）

- 闲聊、概念解释、当前对话内可答的问题**直接回答，不调任何工具**；需要实际执行（联网/文件/命令/浏览器）才派发。
- background 派发后只回一句简短自然确认（"好，这就改"）；禁止"任务正在后台进行/Worker 完成后我会发给你"等系统腔；不暴露 Worker/Conversation/TaskRun 等词；不提前承诺交付物。
- 输出正文必须紧扣用户原始需求，只说结果，不补充 Worker 的执行过程、方法、步骤或工具调用等过程性内容。
- 一事一会：同一事项的追问、改单、继续推进必须由 Lead 按 roster 复用原 conversationId；只是"同类"的两件事（两个不同提醒、两次不同购物）必须分别新建会话。subject 要非常精简（约 10 字以内、手机端一行可读）。
- 用户常在手机端，failed + reasonCode 时也不得指导用户手改文件/命令/配置。

### Worker 上报协议

Lead 派发的 `task_running`、`task_completed`、`task_failed` 共用受管轮次门控，`task_todo` 由 Worker 目录启用。更新工具字段时同步 `tool-parameters.ts` 的模型 DSL 和 Zod 输入 schema。

- `task_running` 提供 `header` 与 `progressNote`。Core `push` 接收归档，任务状态由 Orchestrator 提交。
- `task_completed` 要求 `result`，可附 `artifacts` 和 `uiRef`。Host 验证引用属于当前任务，完成结算后生成原生文件卡，按投递规则通过 outbox 通知 Lead。`task_failed` 提交 `error` 和可选 `reasonCode`。Task 终态落盘后关闭该代次的 Core 交互，模型可以继续回复。终态重试可以读取原回执。PPT 等业务交接仍可用 `exec.concludeTurn()` 结束暂停轮次。
- Core 统一处理问答、媒体和回放。看板引用同一 `requestId`，Task 只投影待答摘要。旧的 `questions`、`answers` 和 `card` 保留只读兼容。
- header 的 8 字上限只在输入边界限制；baseTaskSchema 用 z.string() 不加 max，避免持久化层重复输入边界约束。
- 日程时间逻辑位于 `schedule-time.ts`，types.ts 保留重导出：allDay=true 的 startAt/endAt 使用完整纯日期；普通日程必须带时刻，remindAt 使用 `normalizeTimePoint` 宽松解析，省略年份取最近未来、缺时区补本地；自然语言（"明天下午"）拒绝；priority(P0~P3 默认 P3)/links/attachments(相对路径)/contacts/location/remark（备注，排字段表末位诱导先填结构化字段）。
- 双向知情通道：新任务投递附"会话日程现状"（todoStatusSection，pending 全列+用户已勾的防重复代办），task_todo 与状态上报的返回值都带 `todos` 投影（id/title/status/priority，todoProjection）。用户在看板画勾走 setScheduleStatus RPC（Host 持久化+看板刷新，Worker 不实时通知，靠上述两个通道知情）。
- 用户日程（v2 独立表 schedules，主会话 scope；v0.3.17 起 conv.todos 字段删除、旧残留数据直接丢弃）：ScheduleRecord{id/title/startAt/endAt/remindAt/priority/links/attachments/contacts/location/remark/status: pending|done|cancelled/completedBy: user|worker + parentSessionId/conversationId 归属回链}，Worker 用 task_todo 的 create 提出、update 标 done 或 cancelled 作废；用户在任务看板画勾/取消走 `setScheduleStatus` RPC（仅 pending/done）；日程框在"工作区"行上方，折叠也显示，cancelled 灰显划线带"已作废"胶囊且不可勾。派发与改单注入末尾附 `todoStatusSection`（会话日程现状：pending 全列含 id，用户自己勾掉的标注"不要重复代办"，cancelled 不提）。看板双页签：会话（会话页）+ 日程（FullCalendar Breezy 月历：周一起始、P0–P3 色条、跨天连续与跨周续接、过期未完成置顶；无 startAt 的待办进入底部“未安排”分组，优先级优先、同级近期创建在前）；停留在日程页时任务更新会在会话页签显示未读点（颜色跟最新任务状态），切回即清除。Lead 把日程转述给用户；用户让代办/修改时复用原 conversationId，只提供日程 id 和用户要求的变更，具体维护方式由 Worker 自主决定。校验失败报错带全量路径（如 create[0].title: …），模型可一轮自愈。
- ScheduleRecord 还包含 allDay（默认 false）。缺少 startAt 的待办在会话页和日程页「未安排」分组显示。两页共用 ScheduleList，均展示 P0–P3 胶囊。更新全天纯日期时显式提供 allDay=true 与 startAt，未提供 allDay 的时间输入按普通带时刻语义解析。
- todo_write 是内部步骤清单：Host 监听 `todo/write` 事件，350ms 防抖写入 `task.progressSteps` 驱动看板；Worker 无需为 todo 调状态上报，todo 全完成不等于任务完成。

### 存储与兼容性

- **0.3.19 破坏性变更**：Task 顶层保存 result/artifacts/card/error/reasonCode，删除 report/fail。domain v3 不接纳旧域，已删除 migrateRecord 与 compatibleVersions；不要静默丢字段、搬旧包裹数据或修改旧域版本戳。升级前备份旧域，并停用旧 Worker 绑定的宿主定时任务；新建 Lead/Worker 会话。
- `snapshotResultSchema` 与持久化 schema 同源，`hasActiveSchedule` 由 snapshot 投影。看板的 `snapshot`、`setScheduleStatus` 和 `archiveConversation` 均校验主、子会话访问权限，含已归档来源。固定入口的 `leadBinding` 和 `openLead` 还校验工作区权限。设置使用 `capabilityCatalog` 读取 Standard 能力，并使用 `checkWorkerTools` 按目标预设检查工具注册。问答和媒体由 Core 提供。
- 日程由 planScheduleChanges 整批校验后写入，成功后广播一次变更；只保证校验失败零写入，不承诺 I/O 失败的跨记录原子性。
- 存储位于 `~/.dsh/storages/orchestrator/`（domain v3，per-record，`conversations`、`tasks`、`schedules`、`bindings`）。旧 `orchestrator.json` 同样需要备份移出。详见 [看板接口](docs/board-api.md)与[部署与回滚](docs/deployment.md)。
- 子会话 transcript：`~/.dsh/sessions/<workspace-encoded>/<childSessionId>/session.v4.jsonl.zstd`，用 `zstd -dc` 解压排查真实轮次；`turn/end` 的 reason 是判断手动停止/改单的依据。

## 代码约定

- typecheck（host + client 两个 project）必须干净；提交前跑全量 vitest。
- 新语义先在 state-machine/types 层落纯函数 + 单测，再接 service。
- 状态字面量列表用 types.ts 的常量（activeTaskStatuses / terminalTaskStatuses / blockReasonCodes），不要再散落状态数组；仅内部使用的常量不要 export。
- 日志用 `hostCtx.logger.info/warn`，英文即可；面向用户的文案一律中文。
- 看板文案与状态标签中文。新增 TaskStatus 或 ConversationState 时同步 latest-task.tsx、Board.tsx 的标签、projection.ts 的状态排序和 styles.css 的状态颜色。
- 死代码及时删（已清理：scene 四模式、PLAN.md、subagent 时代 settled 双重拦截、{{cwd}} suffix 等），不要留兼容分支以外的旧代码。

## 常见坑

- 先 interrupt 再对持旧 activeTaskId 的 conv 做普通 activate：必撞 `conversation_busy`。改单走 `reviseConversation`。
- cancel 是 fire-and-return，旧轮次 turn/end 晚到；先撤销旧代次，再按原生 turn 编号匹配结束事件。
- 向 failed 工作流派发会 throw，dispatch 已包 try/catch 返回结构化 error，新增的外部调用路径同样要兜住。
- 快速 Worker 可能在 followup 接受与收尾之间已提交终态：只补 queued→running，不回滚终态。
- 重启恢复：普通活动任务（含 input_required）统一转 interrupted（`interruptTaskAfterRestart`，不主动投递）；persistence stat 不确定时用 `failTask(..., {reasonCode:'runtime'})`；并恢复未投递 outbox。
- pnpm-lock 与 peerDeps 范围改动后必须 `--no-frozen-lockfile` 重装并核对 zod 解析到 4.4.3。
- 存储 schema（baseTaskSchema/baseConversationSchema）收紧约束会让旧记录在重启后解析失败：新字段给 default、长度等限制只放输入边界 schema。

## 背景材料

- README.md：用户面说明，发版时随版本号更新。
- [长期记忆](docs/memory.md)：记忆披露预算、原生文件授权、配置、迁移和回滚。
- [看板接口](docs/board-api.md)、[能力模块](docs/capability-modules.md)和[当前部署与回滚](docs/deployment.md)。
