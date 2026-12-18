# Orchestrator 任务看板演示

演示直接构建生产 `Board.tsx`、`styles.css`、FullCalendar、Interaction Core 请求视图和 PPT 大纲组件。演示脚本提供会话导航、快照和本地示例数据，供同一组组件运行。任务状态变化使用 Orchestrator 的状态机。页面不连接 DSH，也不需要模型或凭据。

准备 Orchestrator、Interaction Core 和 PPT Workflow 的开发依赖。默认从相邻目录读取两个项目，可用 `DSH_DEMO_CORE` 与 `DSH_DEMO_PPT` 指向其他 checkout。DSH 主题需与 PPT 使用的 Web 组件库同版本，可通过 `DSH_DEMO_THEME` 指定其包目录。

```sh
DSH_DEMO_THEME=/path/to/node_modules/@deepseek-ai/dsh-client-ui-theme npm run demo
```

[打开本机演示](http://127.0.0.1:4177/)。启动时构建当前源码，改动组件后重启即可更新。端口可用 `DSH_DEMO_PORT` 修改。仅构建时运行 `npm run build:demo`，输出到 `dist/demo`。HTTP 服务需把 `api/ppt-outline-editor` 作为 JavaScript 提供。

- 首页默认演示暂停。点「重新演示」，从看板的「待你回答」入口打开真实 PPT 确认卡。
- 点「调整大纲」后，从暂停卡片进入原会话，修改大纲并发送。主会话看板会原地更新，也可以在另一个窗口观察。
- 「模拟任务完成」用于演示终态。日程使用同一看板及日历组件，勾选会更新本地示例快照。
