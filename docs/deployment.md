# Web 部署与回滚

3080 运行在 Apple container `dsh-orchestrator-dev`，使用 DSH `0.3.0-rc.2` Web 和 Node.js `24.22.3`。`/usr/local/bin/dsh` 指向 `/opt/dsh-0.3.0-rc.2/bin/dsh`。Web profile 位于 `/root/.dsh/profiles/web`，编排存储位于 `/root/.dsh/storages/orchestrator`。

## 3080 已部署归档

| 插件 | 归档 | SHA-256 |
|---|---|---|
| Interaction Core `0.3.0-alpha.6` | `/workspace/dsh-interaction-core/dist/cmjt-dsh-interaction-core-0.3.0-alpha.6.tgz` | `7892555f06a323f422d187ef5e97c8dc0a37ba4e7f227af7f4cc189d65a7a26e` |
| Orchestrator `0.4.1-alpha.4` | `/workspace/dsh-orchestrator/dist/cmjt-dsh-orchestrator-0.4.1-alpha.4.tgz` | `e706cc2ccd9bb19e9be117416271699e63a8cc07e43ab8fbb6952b9e545dc51b` |
| PPT Workflow `1.3.0-alpha.5` | `/workspace/dsh-ppt-workflow/dist/cmjt-dsh-ppt-workflow-1.3.0-alpha.5.tgz` | `b3babeac60364309f293769e74ba995480fdc18756919b8cd9ca3ecc63654308` |
| 联网搜索 `1.0.1-alpha.1`（3080 本地兼容包） | `/root/.dsh/local-plugin-archives/cmjt-dsh-web-search-cn-1.0.1-alpha.1.tgz` | `a6bee58f7a9af2f539ab86e0ad7b5948de2022fa1618a11adf268b373bc8b362` |

## 构建与安装

1. 用 `container exec dsh-orchestrator-dev /usr/local/bin/dsh --version` 核对目标 CLI。运行两套 TypeScript 检查和全量测试，用 `pnpm pack:dist` 构建归档。候选包在独立 `DSH_HOME` 和 Web 端口安装，跨包验收和部署使用同一组归档。
2. 让活动任务结束并停止 Web。备份 Web profile、会话和存储，备份目录仅容器 root 可访问。
3. 切换运行时需用目标版本的 CLI 安装同时换版的全部插件。当 profile 已有私库来源的依赖时，使用私库和现有的 `/root/.dsh/.pnpm-store`。核对插件版本和配置后切换 CLI 链接并启动 Web。

```sh
container exec dsh-orchestrator-dev /opt/dsh-0.3.0-rc.2/bin/dsh plugin --profile web add \
  /workspace/dsh-interaction-core/dist/cmjt-dsh-interaction-core-0.3.0-alpha.6.tgz \
  /workspace/dsh-orchestrator/dist/cmjt-dsh-orchestrator-0.4.1-alpha.4.tgz \
  /workspace/dsh-ppt-workflow/dist/cmjt-dsh-ppt-workflow-1.3.0-alpha.5.tgz \
  /root/.dsh/local-plugin-archives/cmjt-dsh-web-search-cn-1.0.1-alpha.1.tgz \
  --registry http://36.138.53.195:4873/ \
  --store-dir /root/.dsh/.pnpm-store
container exec dsh-orchestrator-dev ln -sfn /opt/dsh-0.3.0-rc.2/bin/dsh /usr/local/bin/dsh
./scripts/start-dsh-web-container.sh --restart
```

示例使用当前部署的归档，更新时替换为已验收归档的绝对路径。联网搜索的本地兼容包沿用 1.0.0 的 Host 和客户端代码，只更新了 RC2 版本声明。`dsh-request-params` 继续使用 `0.3.1`。既有的 Core 随包模块配置会保留启用角色。

## Web 验收

1. 登录隔离 Web 后检查 `/api/agentPresets/list` 中主控和通用执行预设均健康。新建主控会话并打开已有主控会话，各执行一次派发或复用，验证工具真实进入模型请求，且看板只加载本会话的数据。
2. 在受管轮次检查进展、问答、待办和结果，随后在同一个 Worker 手工发起一轮，确认专项工具和「任务上报」规则撤回。跨包制品场景用原生 `present` 呈现，检查 Core 动作出现在对应文件卡。
3. 在生产看板的「日程」页勾选并取消待办，再到「插件 → 内置插件配置 → 主控模式」打开模块，编辑保存并刷新验证持久化。可用确定性的模型回包驱动场景，入口与实际部署相同。

## 回滚

- 如果弹出 `Unknown agent preset: may-orchestrator-lead`，先查 `/root/.dsh/logs/web.log` 中的 `may-dsh-orchestrator` 宿主加载诊断。若 `AgentToolRegistry` 导入失败，检查 Web profile 的 `node_modules/@deepseek-ai` 是否仍有链接指向旧 CLI 的 `/opt/dsh-0.2.2-rc.1`。把这些旧链接移入私有备份目录后重启，让插件使用当前宿主依赖。
- RC1 回滚快照位于 `/root/.dsh/.dsh-rc2-rollback.ggv72F`，包含 `profiles/web`、`sessions`、`storages` 和 `dsh-target`。
- 回滚前备份现状并停止 Web，恢复成组的 CLI、profile 和数据后启动并验证。恢复数据会回到备份时点。
- 未完成任务在重启后按任务恢复规则结算。待投递结果继续重试。若 Lead 已接收但回执尚未持久化时掉电，结果可能重复送达。
