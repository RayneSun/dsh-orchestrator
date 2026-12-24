# Navi Web 部署与回滚

3080 在 Apple container `dsh-orchestrator-dev` 运行 DSH Web `0.3.0-rc.3` 和 Node.js `24.22.3`。CLI 为 `/usr/local/bin/dsh`，Web profile 位于 `/root/.dsh/profiles/web`，编排存储位于 `/root/.dsh/storages/orchestrator`。

## 当前部署

| 插件 | 容器归档路径 | SHA-256 |
|---|---|---|
| Navi `0.4.4`（`@cmjt/dsh-orchestrator`） | `/workspace/dsh-orchestrator/dist/cmjt-dsh-orchestrator-0.4.4-navi-37777b06c8a6.tgz` | `37777b06c8a6a7160db43988b784f806fd8de57cdbdc60d036a5514c61058732` |
| Interaction Core `0.3.2` | `/workspace/dsh-interaction-core/dist/cmjt-dsh-interaction-core-0.3.2.tgz` | `81f97c3a13f693be07a12a7b284ad9637434275fb7f3f24167301ff750f9379a` |
| PPT Workflow `1.3.2` | `/workspace/dsh-ppt-workflow/dist/lead-web-v6.Ky5U8n/cmjt-dsh-ppt-workflow-1.3.2.tgz` | `34161ceb5e239a4b4558183087762ec2dac2a87ad4756c695743bd7c13a592ef` |

Navi 与必需的 `@cmjt/dsh-interaction-core@^0.3.0` 安装并启用于同一 profile。已安装的前端、宿主与固定名称提示词均与 Navi 归档一致。此次切换保留了 Web 配置、Core、PPT 及暂停任务。[司南 Web 设计与验收](design/lead-web-v6/README.md)

## 构建与安装

1. 核对容器中的 `dsh --version` 和 `node --version`。执行两套 TypeScript 检查、全量测试、构建和包清单校验，再在 `dist/` 打包并记录 SHA-256。
2. 将同一份归档装进独立 Web profile 检查。切换 3080 前确认执行和排队任务已结束、待答请求已处理。停止 Web 后备份 profile、会话和编排存储。涉及长期记忆时一并备份自定义记忆目录和宿主调度数据。[长期记忆迁移与回滚](memory.md#旧插件切换与回滚)
3. 从绝对路径安装已检查的归档，核对版本、配置及启用的配套后启动 Web。

```sh
container exec dsh-orchestrator-dev /usr/local/bin/dsh plugin --profile web remove \
  @cmjt/dsh-orchestrator \
  --config.registry=http://moma.hq.cmcc/moma-harness/npm/ \
  --store-dir /root/.dsh/.pnpm-store
container exec dsh-orchestrator-dev /usr/local/bin/dsh plugin --profile web add \
  /workspace/dsh-orchestrator/dist/cmjt-dsh-orchestrator-0.4.4-navi-37777b06c8a6.tgz \
  --registry http://moma.hq.cmcc/moma-harness/npm/ \
  --store-dir /root/.dsh/.pnpm-store
./scripts/start-dsh-web-container.sh
```

## Web 验收

- 在 [3080](http://127.0.0.1:3080/) 打开「司南」，检查入口图标、固定页头、聊天头像、「子会话」与「日程」和「返回司南」。插件列表显示 Navi，内置配置显示「司南·设置」。
- 在隔离 profile 验证派发、复用、待答和制品交付。核对同一 Core 请求在两处答复后的状态、原生 `present` 文件卡和日程勾选结果。
- 在隔离 profile 验证司南的固定名称进入模型请求。分别检查长期记忆开启和关闭的请求，确认工作区、工具、Skill 和预设切换行为。[长期记忆验收](memory.md#隔离验收)

## 回滚

本次部署前的快照位于容器 `/root/.dsh/.dsho-navi-rollback.PwFzBk`，包含 `web` profile、`sessions` 和 `storages`。上一归档为 `dist/cmjt-dsh-orchestrator-0.4.4-v6-a602bc9ab323.tgz`。

回退插件时，先备份现状并停止 Web，按安装步骤切换到上一归档并核对 profile 配置。保留切换后产生的会话和编排数据。只有恢复存储时才使用同批次的会话及编排备份，恢复后的数据会回到备份时点。启动后复查预设加载、暂停任务和浏览器功能。
