# Web 部署与回滚

3080 的 RC3 部署运行在 Apple container `dsh-orchestrator-dev`，使用 DSH `0.3.0-rc.3` Web 和 Node.js `24.22.3`。`/usr/local/bin/dsh` 指向 `/opt/dsh-0.3.0-rc.3/bin/dsh`。Web profile 位于 `/root/.dsh/profiles/web`，编排存储位于 `/root/.dsh/storages/orchestrator`。

## 3080 已部署归档

2026-12-18 回读 Web profile 安装记录和归档 SHA-256。Orchestrator 的包内版本为 `0.4.3`，3080 使用带白日梦更新的候选构建。正式渠道的 `0.4.3` 可按发行页归档指纹识别。

| 插件 | 归档 | SHA-256 |
|---|---|---|
| Interaction Core `0.3.1+actions.3080.20261218` | `/workspace/dsh-ppt-workflow/dist/deploy/3080.actions.4AZSx7/cmjt-dsh-interaction-core-0.3.1+actions.3080.20261218.tgz` | `9e34b7b0f71b9495689495ff9be2f440a6016f7564c455eeebccb16b92c24dc2` |
| Orchestrator `0.4.3`（白日梦候选构建） | `/workspace/dsh-orchestrator/dist/cmjt-dsh-orchestrator-0.4.3-daydream-lead-9aebac9cb8f3.tgz` | `9aebac9cb8f3a7ae95f8331d31da45f6747586f4007e2ad2c02a7dad9fc66bfd` |
| PPT Workflow `1.3.1+outline.3080.20261218.2` | `/workspace/dsh-ppt-workflow/dist/deploy/3080.unlock.2dPlfS/cmjt-dsh-ppt-workflow-1.3.1+outline.3080.20261218.2.tgz` | `53fa305d77ee916d7dbde639789892cf1dbc0e213f37e085cf2f187f883bfeff` |

Orchestrator 要求在同一 profile 安装并启用 `@cmjt/dsh-interaction-core@^0.3.0`。

## 构建与安装

1. 在容器内核对目标 CLI 的 `dsh --version` 与 `node --version`。运行两套 TypeScript 检查和全量测试，用 `pnpm pack:dist` 构建归档。候选包在独立 `DSH_HOME` 和 Web 端口安装，跨包验收和部署使用同一组归档。
2. 让活动任务结束并停止 Web。备份 Web profile、会话和存储，备份目录仅容器 root 可访问。
3. 更换已安装的插件归档前，记录启用的 Core 模块角色和自定义配置。涉及长期记忆时，同时备份自定义记忆目录和宿主调度数据。移除待升级的插件后，从归档绝对路径安装。3080 的 Web profile 使用私库和现有的 `/root/.dsh/.pnpm-store`。核对版本与配置后启动 Web。[长期记忆迁移与回滚](memory.md#旧插件切换与回滚)

```sh
container exec dsh-orchestrator-dev /opt/dsh-0.3.0-rc.3/bin/dsh plugin --profile web remove \
  @cmjt/dsh-orchestrator \
  --config.registry=http://36.138.53.195:4873/ \
  --store-dir /root/.dsh/.pnpm-store
container exec dsh-orchestrator-dev /opt/dsh-0.3.0-rc.3/bin/dsh plugin --profile web add \
  /workspace/dsh-orchestrator/dist/cmjt-dsh-orchestrator-0.4.3-daydream-lead-9aebac9cb8f3.tgz \
  --registry http://36.138.53.195:4873/ \
  --store-dir /root/.dsh/.pnpm-store
./scripts/start-dsh-web-container.sh --restart
```

示例安装上表记录的 Orchestrator 候选包。开始前核对已安装的 Core 和 PPT Workflow 归档。`scripts/start-dsh-web-container.sh` 是 3080 宿主机上的本地脚本。

## Web 验收

Orchestrator `0.4.1` 与 Core `0.3.0` 已在 DSH `0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3` 的独立 Web profile 实测。覆盖主控与通用执行工具白名单、Standard 模块工具和提示词、同一工作流复用、受管上报及撤回、Core 双入口问答和结果卡回投。

3080 升级到 Orchestrator `0.4.2` 后通过认证和 RPC 烟测，覆盖 Standard、主控与通用执行预设，以及 Core 和 PPT 的能力目录。本版本在隔离 Web 实测模块默认启用、单击保存开关、刷新后回读和保留编辑草稿。

Orchestrator `0.4.3-alpha.1` 在隔离 RC3 Web 验证了主控和通用执行的模型请求都包含 Skill 的名称和描述，且能通过 `skill` 读取说明。3080 切换后通过认证和 RPC 烟测。

1. 登录隔离 Web 后检查主控和通用执行预设。通过主控派发和复用工作流，检查工具真实进入模型请求，以及看板只加载本会话的数据。
2. 在受管轮次检查进展、待办和结果，分别从任务看板、Worker 会话回答 Core 问题，确认答复同步到两个入口。随后在同一个 Worker 手工发起一轮，确认专项工具和「任务上报」规则撤回。
3. 在隔离看板的「日程」页勾选并取消待办，再到「插件 → 内置插件配置 → 主控模式」打开模块，编辑保存并刷新验证持久化。跨包制品场景用原生 `present` 呈现，检查 Core 动作出现在对应文件卡。
4. 长期记忆验收要检查三个预设的实际模型请求和旧会话回放。用隔离 profile 手动运行两次白日梦，核对专用会话复用和逐轮回滚目录，再确认停用记忆会暂停任务。[长期记忆验收](memory.md#隔离验收)

## 回滚

- 如果弹出 `Unknown agent preset: may-orchestrator-lead`，先查 `/root/.dsh/logs/web.log` 中的 `may-dsh-orchestrator` 宿主加载诊断。若 `AgentToolRegistry` 导入失败，检查 Web profile 的 `node_modules/@deepseek-ai` 是否仍有链接指向旧 CLI 的 `/opt/dsh-0.2.2-rc.1`。把这些旧链接移入私有备份目录后重启，让插件使用当前宿主依赖。
- 从白日梦候选构建回退到前一版 Hippocampus 候选构建，使用 `/root/.dsh/.dsho-daydream-lead-rollback.biPsmW` 中的 `web` 和同批备份的 `schedule.json`。进一步回到旧记忆布局时，核对 `/root/.dsh/.dsho-hippocampus-rollback.gRqd3t` 中的 `web`、`schedule.json` 和最新记忆文件。
- 从 Orchestrator `0.4.3-alpha.2` 回退到 `0.4.3-alpha.1`，使用 `/root/.dsh/.dsho-043a1-rollback.ZGiCHv` 中的 `web` profile。
- 从 Orchestrator `0.4.3-alpha.1` 回退到 `0.4.2`，使用 `/root/.dsh/.dsho-042-skill-rollback.CEFPPS` 中的 `web` profile。该目录保留了切换前的会话和存储快照。
- 从 Orchestrator `0.4.2` 回退到 `0.4.1`，使用 `/root/.dsh/.dsho-041-rollback.OjQzf3` 中的 `web` profile。该目录内也保留了升级前的会话和存储快照。
- 从 Orchestrator `0.4.1` 回退到 RC3 Alpha 时使用 `/root/.dsh/.dsh-formal-rollback.ZUnQBV`。
- RC3 回退到 RC2 使用 `/root/.dsh/.dsh-rc3-rollback.FoCiSV`。上一轮 RC2 回退到 RC1 的历史快照为 `/root/.dsh/.dsh-rc2-rollback.ggv72F`。
- 回滚前备份现状并停止 Web，恢复成组的 CLI、profile 和数据后启动并验证。恢复数据会回到备份时点。
- 未完成任务在重启后按任务恢复规则结算。待投递结果继续重试。若 Lead 已接收但回执尚未持久化时掉电，结果可能重复送达。
