# 长期记忆

长期记忆与 Orchestrator 一起安装。Standard、主控助理和通用执行共享当前 profile 的记忆。设置入口为「插件 → 内置插件配置 → 主控模式 → 长期记忆」。默认开启，切换即时保存。后续模型请求使用新状态，已发出的请求和已执行的文件操作仍按宿主原有流程结束。

## 存储与提示词

默认根目录为 `<DSH profile>/data/dsh-orchestrator/hippocampus/`。`memoryEnabled` 是设置页即时保存的 profile 开关。自定义路径在 profile 的 `cordis.patch.yml` 中配置为 `memoryDir`，支持绝对路径或 `~/`，在插件重新加载配置时生效。请为记忆选用独立目录，该目录会作为相应会话的可写根。

```yaml
- id: may-dsh-orchestrator
  config:
    memoryEnabled: true
    memoryDir: /absolute/path/to/brain
```

| 路径 | 用途 |
| --- | --- |
| `profile.md` | 用户画像。文件不超过 2 KiB 时随请求提供。 |
| `persona.md` | 助理人设和长期原则。文件不超过 4 KiB 时随请求提供。缺少 `persona.md` 时读取既有 `personal.md`，两者都缺失时使用随包默认设定。 |
| `memory/<条目>.md`、`memory/areas/<上级>/<领域>.md` | 按需读取的主题、偏好、决定和资料入口。父目录表示归属，可以继续细分。 |
| `<条目同名目录>/references/` | 从条目正文按需打开的引用。同名引用目录可用子目录。 |
| `skills/<名称>/SKILL.md` | 实际验证过的可复用流程。配套参考和脚本分别放在该 Skill 的 `references/` 与 `scripts/` 下。 |

索引按目录内文件名排序后逐层遍历，收录有 `name` 和 `description` 文件头的 Markdown，文件头须在文件开头的 4 KiB 内闭合。隐藏目录、符号链接、`references/` 和根目录的 `skills/` 跳过。条目以相对于 `memory/` 的路径去掉 `.md` 作为 ID。之前直接放在记忆根目录及其他子目录的条目继续使用 `./` 开头的 ID，例如 `./areas/work`。

上下文为每个条目生成一行 Markdown，列出 ID、名称、描述和可选的 `whenToUse`。索引全量随请求提供，条目越多，上下文占用越大。可用 `hippocampus_read` 按 ID 读取正文，或附 `reference` 读取该条目 `references/` 下的 `.md` 或 `.txt`。画像或设定超出摘要预算时，模型只收到按需读取提示，可分别传 `{"profile": true}` 或 `{"personal": true}`。单文档读取上限为 64 KiB。编辑后，下次模型请求会重新生成索引。

运行时记忆说明、助理设定、用户画像和条目索引组成一段「长期记忆」，排在运行时上下文的工作目录之前。主控、通用执行和 Standard 首轮可用时都会带上这一段。两份摘要分别使用 `<persona.md>` 和 `<profile.md>` 标签，已有自定义 `personal.md` 使用原文件名标签。维护前先加载 `hippocampus-memory`，其中包含查重、落盘和技能沉淀规则。[运行时记忆说明](../prompts/memory.md) · [随包默认设定](../prompts/personal.default.md) · [维护 Skill](../skills/hippocampus-memory/SKILL.md)

记忆说明在主控与通用执行之间共享。开关开启时，主控的「你能做什么」会列出简单维护规则，原生 `write`、`edit` 仅用于记忆目录。事项一经派发，由接手的子会话负责相关记忆。Standard 共用相同的记忆文件、回忆工具和维护 Skill。专用 Worker 继续使用自己的预设。

记忆有更新时，模型只收到最新的记忆快照。旧插件切换到内置记忆后，已有 Standard 会话也会撤回旧插件的记忆快照。关闭时，后续模型请求撤回自动注入的记忆快照、Skill 目录和回忆结果。原始会话事件和已写入的文件仍保留在磁盘。

Orchestrator 通过 DSH 注册当前会话的实际记忆目录为可写根。该授权在 `workspace-write` 下生效，显式的 `read-only` 会话仍遵循原来的只读权限。关闭开关会撤回工具、Skill、提示词和此目录授权。已有记忆文件继续保存在磁盘，重新开启即恢复使用。

## 自进化 Skill

已验证且能复用的方法可以写入 `skills/<名称>/SKILL.md`。目录名与文件头 `name` 使用同一个英文短横线名称，`description` 描述用途，`whenToUse` 可补充使用条件。主控、通用执行和 Standard 在原生 Skill 目录看到名称和说明，通过 `skill` 按需加载正文。新增和修改后无需重启。自进化 Skill 随长期记忆开关启停，外部插件仍按各预设的白名单与装配策略接入。

## 白日梦

长期记忆首次可用时，Orchestrator 在 DSH「自动化任务」登记一次「白日梦」，默认每周五 14:00，采用宿主时区。首次触发用「主控助理」预设新建专用会话，后续定时触发和手动运行复用此会话。该会话只接收白日梦任务，并使用记忆维护工具。升级时，使用旧预设的任务会原地更新投递目标，旧记录保留，下一次触发建立可复用的主控会话。可以在自动化任务里调整时间、手动运行、暂停或删除。删除后，插件重启时也不会重新登记。

关闭长期记忆会暂停由插件登记且正在启用的任务。重新开启时，只恢复由记忆开关暂停且期间未被编辑的任务。手工暂停的任务继续由用户管理。

白日梦先加载 `hippocampus-memory`，盘点重复条目、索引和断链，整理已确认的助理设定、用户画像与用途兼容的 Hippocampus Skill。写入范围为记忆目录和本轮回滚目录。维护提示词要求修改前备份原文，修改后回读。归并后可在旧 ID 留下引用入口。每次结果保存在原生调度记录和同一个专用会话。[维护提示词](../prompts/daydream.md)

`<DSH profile>/data/dsh-orchestrator/daydream/registration.json` 记录原生任务与专用会话的绑定，以及由开关暂停时的版本。备份或恢复白日梦时，将它和同一时点的宿主调度数据一起保留。每轮的文件备份位于同级 `workspace/.tmp/memory-maintenance/<会话 ID>/turn-<轮次>/`。

## 旧插件切换与回滚

1. 记录旧插件的 `brainDir`、当前版本和配置。备份旧数据目录及 profile 配置。如果使用了自定义 `brainDir`，先把同一路径设为 Orchestrator 的 `memoryDir`。
2. 在同一 profile 停用独立的 `@cmjt/dsh-hippocampus`，保留旧数据目录。安装含内置记忆的 Orchestrator 和其必需的 Interaction Core。独立 Hippocampus 仍随 profile 启动时，内置记忆等待旧插件停用。
3. 新默认目录优先从 `<DSH profile>/data/dsh-orchestrator/memory/` 复制。此前未导入独立插件的 profile 会使用 `<DSH profile>/data/dsh-hippocampus/`。旧目录只有 `personal.md` 时，将其复制为 `persona.md`，画像、条目路径和 ID 保持可用。迁移先核对冲突，已有相同文件直接复用。成功后写入 `.hippocampus-layout-migrated`，源目录保留，后续启动跳过重复导入。核对冲突后，重新打开长期记忆或重新加载插件可重试。自定义目录直接按原路径使用。
4. 从长期记忆上下文核对根路径和画像，再查阅常用条目及引用，确认新文件能写入并回读。仅关闭记忆可直接用设置开关。回到旧插件时，先保存新根中的实质变更，再关闭内置记忆，恢复旧插件及其配置。默认旧目录从未被修改。若两边共用了自定义目录，恢复旧时点要使用第一步的备份。

## 隔离验收

- DSH `0.3.0-rc.3` Web 和确定性模型适配器覆盖三个预设的首轮注入、空目录和编辑后的刷新。核对了模型实际收到的系统指令、动态上下文、工具和原生 Skill 目录；回忆正文只通过实际工具调用获得。
- 首轮「长期记忆」位于运行时上下文首项。实测主控、独立通用执行、受管通用执行及 Standard，覆盖旧系统提示词中的记忆段撤回和随包默认助理设定。
- 主控和通用执行实际加载 Skill、读原文、原生新建与编辑，再回读。主控写入工作区的尝试被拒绝，显式只读会话也无法写入记忆。浏览器展开工具组显示「正在回忆」。
- 浏览器关闭开关后，三个预设的下一轮均撤回记忆上下文、工具、Skill 和目录授权。刷新设置页仍为关闭，重新开启后原有记忆可读。
- 用打包安装的 Orchestrator 和 Interaction Core 启动独立 profile，核对旧根、新根及备份的字节。恢复临时 profile 的旧插件配置和本地 Hippocampus 归档后，原画像和条目引用仍能读取。pnpm 离线移除命令缺少缓存元数据，回滚运行时通过恢复 profile 配置和旧归档核验。

3080 的版本与回滚路径独立记录在[部署与回滚](deployment.md)。
