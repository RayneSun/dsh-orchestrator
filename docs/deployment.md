# Web 部署与回滚

3080 运行在 Apple container `dsh-orchestrator-dev`。Alpha `0.4.1-alpha.1` 需要 DSH `0.3.0-rc.1` Web 与 Node.js `^24.22.3 || >=26.13.1`。容器 CLI 路径为 `/usr/local/bin/dsh`。Web profile 位于 `/root/.dsh/profiles/web`，编排存储位于 `/root/.dsh/storages/orchestrator`。

## 上一组验收归档

以下是 2026-12-11 验收时保留的回滚归档。升级候选使用已联验的 scoped Core 归档与 RC1 Web profile。

| 插件 | 归档 | SHA-256 |
|---|---|---|
| Orchestrator `0.3.25-alpha.22` | `/workspace/dsh-orchestrator/dist/cmjt-dsh-orchestrator-0.3.25-alpha.22.tgz` | `0533d211cfe12ae51414e798327dde46f1f57cedb4b37575948bcf0253665373` |
| Interaction Core `0.1.9` | `/workspace/dsh-interaction-core/dist/dsh-interaction-core-0.1.9-standard-module.3.tgz` | `262a4ec9d08961fe9b514ab235cbc1d637091575b8bb7e4fa45317f0656ee03f` |
| PPT Workflow `1.2.0-alpha.1` | `/workspace/dsh-ppt-workflow/dist/deploy/ppt-3080.6l6kHs/cmjt-dsh-ppt-workflow-1.2.0-alpha.1.tgz` | `04c810e16995d62941c150608efa46da310ef31edb6f9cfc97abacc7d12324a2` |

## 构建与安装

1. 用 `container exec dsh-orchestrator-dev /usr/local/bin/dsh --version` 核对目标 CLI。运行两套 TypeScript 检查和全量测试，用 `pnpm pack:dist` 构建归档。隔离 Web 验收和部署使用同一组归档。
2. 让活动任务结束，在更换插件前备份容器内的 Web profile 和编排存储。备份包含私有设置，存放在仅本机可访问的位置。从旧存储域升级时，先备份并移出旧域、停用旧 Worker 绑定的原生日程，再新建会话。
3. 升级插件时在同一个 Web profile 先移除旧版，再使用容器内可访问的归档绝对路径安装候选包。配套插件变更时一起安装，然后从项目根目录重启 Web。

```sh
container exec dsh-orchestrator-dev /usr/local/bin/dsh plugin --profile web remove @cmjt/dsh-orchestrator
container exec dsh-orchestrator-dev /usr/local/bin/dsh plugin --profile web add /workspace/dsh-orchestrator/dist/cmjt-dsh-orchestrator-0.4.1-alpha.1.tgz
./scripts/start-dsh-web-container.sh --restart
```

首次安装时先添加配套的 Interaction Core，再添加 Orchestrator。若 profile 曾独立安装旧 GenUI，先移除旧 GenUI，避免重复渲染。`scripts/start-dsh-web-container.sh` 是本机启停脚本，容器重建资料与恢复细节见本机 `.local/container-dev/runbook.md`。

## 验证与回滚

- 登录 3080，核对已安装版本。在新主控会话验证派发、看板和阻塞提问，打开能力模块检查 Standard 工具和 Skill 目录。
- 当前回滚点为容器内 `/root/.dsh/.orchestrator-0.3.25-alpha.22-rollback.9N3BCw`，其中 `web/` 和 `orchestrator/` 是升级前的配套快照。上一版 Orchestrator 原包保存在 `dist/cmjt-dsh-orchestrator-0.3.25-alpha.21.tgz`。
- 回滚前备份现状并停止 Web。按所选回滚点恢复成组的 profile 和编排存储，确认 profile 引用的旧归档仍可访问，再启动并验证。恢复编排存储会回到备份时点。
