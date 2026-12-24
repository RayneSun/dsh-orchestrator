# 司南任务看板演示

演示直接构建生产看板、FullCalendar、Interaction Core 问答与展示组件、PPT 大纲编辑器。会话、制品和任务快照使用本地示例数据，任务状态变化走 Navi 的状态机。页面无需连接 DSH 或模型。

准备 Navi、Interaction Core 和 PPT Workflow 的开发依赖。默认从相邻目录读取两个项目，可用 `DSH_DEMO_CORE` 与 `DSH_DEMO_PPT` 指向其他 checkout。DSH 主题需与 PPT 使用的 Web 组件库同版本，可通过 `DSH_DEMO_THEME` 指定其包目录。

```sh
DSH_DEMO_THEME=/path/to/node_modules/@deepseek-ai/dsh-client-ui-theme npm run demo
```

[打开本机演示](http://127.0.0.1:4177/)。启动时构建当前源码，改动组件后重启即可更新。端口可用 `DSH_DEMO_PORT` 修改。仅构建时运行 `npm run build:demo`，输出到 `dist/demo`。HTTP 服务需把 `api/ppt-outline-editor` 作为 JavaScript 提供。

1. 点「演示任务进度」回到任务刚启动的状态。点「推送下一条进度」查看首条和后续进度。展开任务可查看步骤，折叠后仍能收到更新。点「模拟任务完成」查看终态。
2. 点「演示大纲交接」，从看板的「待你回答」打开 PPT 确认卡。点「调整大纲」进入对应的子会话，编辑并发送后任务恢复。点「确认大纲」则留在司南。
3. 任务完成后可预览或下载示例大纲，还能打开可视化结果。切换到「日程」再返回，最近一次打开的资源入口仍在。勾选日程后，子会话和日程页共享同一状态。
4. 点「打开子会话」右侧的归档图标。按 Esc 可取消。确认归档后，运行中的任务会停止，待答请求会撤销，旧链接回到主会话。刷新后卡片保持隐藏，日历仍可勾选待办和预览已完成任务的附件。重新选择演示场景可重置本地示例数据。

用 DSH Web 验收原生标签、会话切换动画、对话图标以及真实文件路径和读取授权。[Web 设计与验收](../design/lead-web-v6/README.md)
