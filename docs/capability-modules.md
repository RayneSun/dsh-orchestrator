# 能力模块

通过模块为主控模式和通用执行分别扩充工具、Skill 和提示词。第三方插件在 Standard 预设注册可共享的能力后，用户可以在编排设置里选用。

## 配置与导入

1. 打开「插件 → 内置插件配置 → 主控模式 → 能力模块」。同一 profile 中启用且声明了模块的插件会自动列出。也可选择「添加模块」或「导入 YAML」。
2. 展开模块，在 Lead 和通用执行页签分别配置工具、Skill 和提示词。工具与 Skill 都可以从 Standard 搜索后批量勾选添加，也可直接填写精确注册名。
3. 在模块标题行启用需要的配套，再用展开区右下角的「保存模块」提交。每次只保存当前模块，其他卡片的草稿保留。导入的配套默认关闭，校验失败时可以继续编辑原草稿。删除模块也在展开区右下角操作。

每份 YAML 定义一个模块，可在设置页导入。插件在 `package.json` 中用 `dsh.orchestrator.module` 指向随包发布的 YAML，例如 `./orchestrator.module.yml`，并用 npm 包名作模块名。插件可以先于 Orchestrator 安装。

随包模块的 Lead 和通用执行配套默认关闭。保存后以用户配置为准，插件升级可以更新模板。停用或卸载来源插件会暂停对应配套并保留已保存配置。删除已保存的配置后，仍启用的插件会显示默认模板。

```yaml
schemaVersion: 1
name: '@example/notes'
description: 查询与维护笔记
targets:
  lead:
    tools: [notes_search]
    context: |-
      # 查询笔记
      需要了解已有记录时，先用 notes_search 查询。
  worker:
    tools: [notes_search, notes_update]
    skills: [notes-management]
    context: |-
      # 维护笔记
      修改前先查询已有记录，再按 notes-management 的说明更新。
```

| 字段 | 规则 |
|---|---|
| `schemaVersion` | 固定为 `1`。 |
| `name` | 唯一名称，使用插件名格式，建议直接填写 npm 包名。 |
| `description` | 可选，用一句话说明组件具备的能力，例如可完成哪些任务、交付什么结果。用于设置页和主控派发判断。 |
| `targets` | 至少配置 `lead` 或 `worker` 中的一项。 |
| `tools`、`skills` | 每套配套的可选清单，填写精确注册名。启用模块的名单按预设合并去重。 |
| `context` | 每套配套的可选 Markdown，按原文注入。建议以一级标题组织说明。 |

配套开关随本地设置保存。旧版通用执行模块会预填到 Worker 配套，首次保存时转为当前格式。

## Standard 能力与提示词

- 在 Standard 预设作用域注册可共享的工具和 Skill，使设置页在未打开 Standard 会话时也能读取目录。可共享工具应能在目标会话独立执行，使用实际调用会话的上下文；Skill 结合当前工作区解析。
- 保存时校验刚启用的配套和新增的工具，准入范围包括目标预设的内置工具与 Standard 中可独立调用的工具。Standard 自身的提示词继续由插件管理。
- 配套已启用，且列出的所有工具和 Skill 在本轮可用时，才注入该配套的提示词。停用配套或卸载其能力后，后续请求会撤回相应说明。
- 通用执行的 GenUI 说明来自已启用的能力模块。`create_ui` 和 `genui` 作为工具和 Skill 可单独使用。
- 通用执行配套已启用、声明了工具或 Skill 且这些能力可用时，主控在「Worker 能做什么」里看到模块的 `description`。能力描述交代能做什么，具体操作说明写在角色配套的 `context` 里。
- 提问模块把工具名、素材和预览写法放在相应角色的 `context`。固定提示词保留何时询问并等待答复的规则。
- Lead 派发的轮次通过 `task_*` 专项工具结算，受管轮次的交付说明随工具提供。手工或原生日程触发的轮次直接在当前会话报告结果。

## DSH 0.3.0-rc.2

首版 Standard、主控和通用执行使用 Native 工具注册表。主控和通用执行按各自的模块白名单装配工具和 Skill。模块说明只有在本步具备对应工具与 Skill 时才生效，系统指令按来源更新和撤回。第三方通过 Standard 注册自己的公开能力，使用已提供的 YAML 协议即可接入。

升级时，旧的随包 `dsh-interaction-core` 配置读为 `@cmjt/dsh-interaction-core`，保留启用角色及自定义配套。已存在 scoped 条目时以该条目为准。手工导入的模块保留自己的名称。
