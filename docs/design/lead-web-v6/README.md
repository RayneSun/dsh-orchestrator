# 司南 Web

适用于桌面 DSH Web。当前设计包含 7 张主画板与 39 张分支画板。归档交互见 01.6–01.8 设计稿。已实现的交互可用[生产组件演示](../../demo/README.md)和[实际 Web 部署](../../deployment.md)验收。

## 司南标识「合流」

| 资源 | 使用位置 |
| --- | --- |
| <img src="../../../assets/icon.svg" width="36" height="36" alt=""> [项目图标](../../../assets/icon.svg) | 项目首页、插件列表与详情、「司南(Navi)」设置卡与详情、演示页和浏览器标签 |
| <img src="../../../assets/lead-mark.svg" width="18" height="18" alt=""> [单色标识](../../../assets/lead-mark.svg) | 左栏展开与收起按钮、司南标签和对话头像。按钮与头像内的标识均为 18 px，头像底圆为 30 px |

两份 SVG 共用同一条轮廓，中心留空。[样式](../../../src/client/brand.css)随客户端构建内联，单色版跟随所在控件的前景色。普通会话、通用执行、子会话来源和任务状态保留各自图标。

普通会话保留 DSH 原生模式选择器，候选与默认预设设置均排除司南。空白司南隐藏模式选择器，已有对话保留只读标签。

## 左右栏与会话

| 场景 | 当前行为 |
| --- | --- |
| 打开司南 | 左栏「新会话」下方提供司南入口。首次点击自动注册并使用 `~/Navi`。已有绑定跨工作区复用。点击时收起左栏并打开「子会话」。左栏列表、置顶和搜索只隐藏绑定的会话。子会话与其他历史会话照常显示 |
| 司南页头 | 左上角固定显示「司南」。右侧「子会话」和「日程」分别打开两个 DSH 原生标签。切换到日程不会关闭子会话、预览或结果标签。空白司南的两个入口位于输入框上方 |
| 进入和返回 | 看板的「打开子会话」、司南回复的来源引用和暂停交接共用原生会话导航。子会话从右侧滑入，标题左侧的「返回司南」使子会话向右滑出。司南恢复已打开的标签、看板位置和日历日期。系统启用减少动态效果时直接切换 |
| 大纲交接 | 普通确认和填写意见在 Interaction Core 弹框完成。「调整大纲」的答复成功且对应任务已暂停后，提交的窗口自动进入原子会话。PPT 打开对应大纲，保留输入框文档引用。在原子会话发送消息后任务恢复 |
| 制品和结果 | 制品支持预览及下载。文件读取按来源 Worker 核验，预览和 GenUI 结果使用独立右侧标签。结果卡在用户点击后加载 |

画板使用 1496 × 900 的视口。「司南入口」演示左栏收起为 56 px、主对话为 856 px、右栏为 584 px。宿主按已保存偏好或视口计算栏宽。新右栏在这一视口默认约 673 px，也可拖动调整。

## 对话与任务进度

每轮开始即显示 30 px 圆形图标。完成后，原生耗时折叠按钮与普通回复保持相同起点。能唯一匹配到子会话的回投，在折叠按钮右侧间隔 14 px 显示来源链接。运行中尚无折叠按钮时，来源链接紧跟头像。DSH 负责消息正文、过程折叠、错误和动作栏。司南的原生文件卡通过操作槽提供下载。

看板每个会话只展示当前或最近一轮任务。优先按状态排序，其次按是否有未完成日程、任务更新时间排序。待操作、暂停与失败置于「优先处理」。其他项显示本周、上周或更早，时间分组和排序冲突时显示行内时间标签。待答和待办在折叠态可操作，定时和静默保留图标。

任务刚启动时显示等待首条进度，收到上报后在同一行更新短标题与摘要。展开后可查看执行步骤和完成数量，没有步骤时隐藏展开箭头。进入待答时，「待你回答」在同一个区域替换运行摘要，执行步骤同时隐藏。灰色底栏展示创建、更新、耗时或「已恢复」及已知模型。在 584 px 侧栏内，设计样例的卡片宽 552 px，折叠高 101 px，展开四步高 204 px。运行时使用绿色呼吸灯和文字扫光，系统启用减少动态效果时保持静态。

## 子会话归档设计

[01.6  归档入口 · 悬停](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=70%3A8060) · [01.7  归档已结束的会话](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=70%3A8508) · [01.8  停止并归档](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=70%3A8961)

每张卡片的标题行从左到右依次为展开按钮与标题、状态、「打开子会话」、归档图标。归档按钮占 26 × 26 px，图标 16 px，与「打开子会话」间隔 8 px。卡片折叠和展开时都能操作，悬停或键盘聚焦时提示「归档会话」。点击只打开确认框。确认框标明会话名称和不可恢复的后果，运行中显示「停止并归档」。取消或按 Esc 返回原卡片。

归档成功后，子会话退出看板和司南的候选列表，历史 ID 永久失去复用资格。用户明确放弃事项或要求清理时，司南可以调用 `orchestrator_archive` 归档一个或多个会话。

「断舍离」默认每周五 14:00 在同一个维护会话执行。候选时间只取会话最后一次任务的 `endedAt`，早于执行时间往前推 `forgetDay` 天才入选。「司南(Navi)」可调整天数，默认 15 天。缺少结束时间的会话跳过。置顶与否不参与筛选。

关联定时任务、存在未结束任务（含暂停和待答）、未完成用户待办或待投递结果的会话均跳过。其余候选按最后一次任务结束时间从近到远排列，模型结合内容判断是否值得保留。维护工具只接受本轮候选，执行前再次核对资格。

## 代码与数据

| 模块 | 当前职责 |
| --- | --- |
| [入口限制](../../../src/lead-guards.ts)、[原生列表](../../../src/client/lead-surfaces.tsx) | 限制创建、预设切换和分叉，过滤左栏与模式选项。保留 DSH 原始会话数据和子插槽 |
| [入口与标签](../../../src/client/index.tsx)、[司南绑定](../../../src/lead-session.ts) | 注册宿主插槽与右栏标签，Host 校验权限并查找固定会话 |
| [导航](../../../src/client/navigation.ts)、[回投引用](../../../src/client/delivery-source.tsx) | 记录当前窗口的来源会话，复用子会话导航。匹配已投递的消息标识，保留 DSH 原生过程控件 |
| [看板](../../../src/client/Board.tsx)、[快照投影](../../../src/client/board/projection.ts)、[最新任务](../../../src/client/board/latest-task.tsx) | 从同一快照投影排序、待答、日程、最新任务、摘要和执行步骤 |
| [快照订阅](../../../src/client/task-attention.ts) | 同一个 Lead 共享快照请求。收到 `commands/change` 时刷新，另有 5 秒轮询 |
| [文件及 GenUI](../../../src/client/board/resources.tsx)、[日程](../../../src/client/schedule-pane.tsx) | 复用宿主文件能力和 Core 展示视图，以 FullCalendar 渲染月历 |
| [暂停协议](../../board-api.md#暂停与续接) | 本地答复回执和暂停快照可任意先到。看板匹配任务、请求和目标会话，超时或离开看板后撤销自动跳转 |

## Pixso 画板

- [01  司南入口](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A6726) · [01.1  展开回复过程](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=62%3A3771) · [01.2  展开左栏](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=47%3A6035) · [01.3  调宽右栏](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=47%3A5757) · [01.4  双栏展开](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=47%3A5479) · [01.5  收起右栏](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=47%3A6313)
- [02  任务进度](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A6962) · [02.1  失败原因](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A9661) · [02.2  收入核对结果](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A7197) · [02.3  会议纪要结果](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A11556) · [02.4  天气结果](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A11769)
- [03  制品预览](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A7579) · [03.1  保留表格标签](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=47%3A6957) · [03.2  查看收入图表](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A7426) · [03.3  保留图表标签](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=47%3A7481) · [03.4  预览会议纪要](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A11968) · [03.5  保留纪要标签](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=47%3A7228)
- [04  子会话](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A7720) · [04.1  查看收入明细](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=47%3A6591) · [04.2  核对区域收入](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A11102) · [04.3  查看周报错误](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A10953) · [04.4  阅读会议纪要](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A11255) · [04.5  查看纪要文件](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=47%3A6778) · [04.6  查看天气对比](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A11412)
- [05  确认大纲](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A7910) · [05.1  填写修改意见](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A8455) · [05.2  按意见修改中](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A9192) · [05.3  在子会话确认](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A10791) · [05.4  只读预览](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=41%3A3661) · [05.5  在子会话反馈](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=41%3A4397) · [05.6  意见已提交](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=41%3A4697) · [05.7  大纲已确认](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=41%3A4539)
- [06  调整大纲](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A8178) · [06.1  收起编辑栏](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=41%3A3806) · [06.2  暂停与续编](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A8724) · [06.3  发送新大纲](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=41%3A3516) · [06.4  查看发送记录](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=43%3A3928) · [06.5  继续制作](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A8954)
- [07  日程](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A10382) · [07.1  切换日期](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A10590) · [07.2  勾选待办](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A9891) · [07.3  同步完成状态](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=30%3A12100) · [07.4  保留文件预览](https://pixso.cn/app/design/sTl2prRzf58AXYyvwXqOUQ?page-id=19%3A4155&item-id=62%3A4058)

## 验收

- 刷新司南，等会话与右栏挂载后检查「子会话」自动打开。刷新普通会话应停留在原处。从自动化任务页点击司南应退出全页面板。空白司南点新会话后应进入普通预设，再点司南仍打开原会话。
- 在 DSH Web 中点击左栏「司南」，核对名称、图标、固定会话和右栏自动展开。切换「子会话」和「日程」后，已打开的标签、展开项和所选日期应保留。
- 从「打开子会话」、回复的来源引用和「调整大纲」进入子会话，核对滑入、原生标题、返回按钮和返回后的侧栏状态。在确认大纲时留在原会话，调整大纲只提交一次。
- 核对启动提示、首条和后续进度、折叠更新、步骤及终态。制品预览、下载和可视化按点击打开。月历勾选后更新同一个快照。
- 在「司南(Navi)」核对设置卡和详情的项目图标。在测试 profile 观察司南两种记忆状态下的系统提示词与首轮请求，并确认旧会话仍使用同一预设标识。

[当前 3080 部署与回滚](../../deployment.md) · [生产组件演示](../../demo/README.md)
