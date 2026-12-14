# Web 部署与回滚

3080 运行在 Apple container `dsh-orchestrator-dev`，使用 DSH `0.3.0-rc.1` Web 和 Node.js `24.22.3`。`/usr/local/bin/dsh` 指向 `/opt/dsh-0.3.0-rc.1/bin/dsh`。Web profile 位于 `/root/.dsh/profiles/web`，编排存储位于 `/root/.dsh/storages/orchestrator`。

## RC1 配套归档

| 插件 | 归档 | SHA-256 |
|---|---|---|
| Interaction Core `0.3.0-alpha.4` | `/workspace/dsh-interaction-core/dist/cmjt-dsh-interaction-core-0.3.0-alpha.4.tgz` | `3dc7fa6a9e097e80cabbe05788281e04218ab51e88bea2b15b643c3fba7bc709` |
| Orchestrator `0.4.1-alpha.2` | `/workspace/dsh-orchestrator/dist/cmjt-dsh-orchestrator-0.4.1-alpha.2.tgz` | `ed2aaabf270a0a60a58607f4ff2051a35eed94d4fe52b65ba8f54a31727d9f67` |
| PPT Workflow `1.3.0-alpha.2` | `/workspace/dsh-ppt-workflow/dist/cmjt-dsh-ppt-workflow-1.3.0-alpha.2.tgz` | `2ae65ec96824be0f89dcbc48d4cae9fc73b936ca2032f5af24ad9ca33be511f7` |

## 构建与安装

1. 用 `container exec dsh-orchestrator-dev /usr/local/bin/dsh --version` 核对目标 CLI。运行两套 TypeScript 检查和全量测试，用 `pnpm pack:dist` 构建归档。隔离 Web 验收和部署使用同一组归档。
2. 让活动任务结束并停止 Web。备份 Web profile、会话和存储，备份目录仅容器 root 可访问。
3. 在同一个 Web profile 移除上一组插件，再按 Core、Orchestrator、PPT 的顺序传入配套归档。3080 的既有 profile 使用 `/root/.dsh/.pnpm-store`，安装和移除时都要传入此 store。

```sh
container exec dsh-orchestrator-dev /usr/local/bin/dsh plugin --profile web remove \
  @cmjt/dsh-orchestrator @cmjt/dsh-ppt-workflow dsh-interaction-core \
  --store-dir /root/.dsh/.pnpm-store
container exec dsh-orchestrator-dev /usr/local/bin/dsh plugin --profile web add \
  /workspace/dsh-interaction-core/dist/cmjt-dsh-interaction-core-0.3.0-alpha.4.tgz \
  /workspace/dsh-orchestrator/dist/cmjt-dsh-orchestrator-0.4.1-alpha.2.tgz \
  /workspace/dsh-ppt-workflow/dist/cmjt-dsh-ppt-workflow-1.3.0-alpha.2.tgz \
  --store-dir /root/.dsh/.pnpm-store
./scripts/start-dsh-web-container.sh --restart
```

示例的移除命令适用于仍装着无作用域 Core 的旧 profile。以后升级时使用 `@cmjt/dsh-interaction-core` 作为包名。Orchestrator 读取旧的 Core 随包模块配置时保留原启用角色。`scripts/start-dsh-web-container.sh` 是本机启停脚本，容器重建资料见本机 `.local/container-dev/runbook.md`。

## 验证与回滚

- 登录 3080 后检查 `/api/agentPresets/list` 能读到健康的 `may-orchestrator-lead` 和 `may-orchestrator-worker`，再打开一条已有主控会话核对任务看板。Web 登录成功只验证页面可访问。隔离 Web 验收覆盖任务派发、双端问答、模块保存和 PPT 代交付回执。
- 如果弹出 `Unknown agent preset: may-orchestrator-lead`，先查 `/root/.dsh/logs/web.log` 中的 `may-dsh-orchestrator` 宿主加载诊断。若 `AgentToolRegistry` 导入失败，检查 Web profile 的 `node_modules/@deepseek-ai` 是否仍有链接指向旧 CLI 的 `/opt/dsh-0.2.2-rc.1`。把这些旧链接移入私有备份目录后重启，让插件使用当前宿主依赖。
- 本次切换前的快照位于 `/root/.dsh/.dsh-030-rc1-rollback.ghuiXH`，包含 `profiles/web`、`sessions`、`storages` 和原 CLI 路径。旧 CLI 保留在 `/opt/dsh-0.2.2-rc.1/bin/dsh`。
- 回滚前备份现状并停止 Web，恢复成组的 CLI、profile 和数据后启动并验证。恢复数据会回到备份时点。
