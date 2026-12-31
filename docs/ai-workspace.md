# AI 工作区

AI 工作区采用声明式骨架 + 分层模块化架构，支持在右侧停靠栏与全屏工作台之间无缝切换，提供「对话」「生图」「生视频」三大工作模式。关闭面板不停止后台生成任务；提示词、参考图和各模式的供应商选择保存在用户 AI 设置中。

图片支持 Images（文生图、multipart 图生图）、Responses（文本驱动、SSE 预览）、Gemini 原生（含参考图）、百炼原生文生图。接口协议是独立配置；模型列表只是候选建议。百炼图生图仍不支持。

首期视频仅开放 `grok-imagine-video`，使用 New API 的 `POST /v1/video/generations` 与 `GET /v1/video/generations/:task_id`。图生视频最多一张参考图；视频参数留空时不发送，由上游决定默认值。供应商地址可以包含或省略 `/v1`。不自动尝试其他协议或切换供应商。

## 模块架构

- **声明式壳层（`index.html`）**：`#ai-panel` 直接声明顶栏、模式 Tab（含活跃任务徽标）、对话侧栏、上下文工具栏、茶话会状态条、消息流、锚定输入盒以及独立的生图/生视频视图容器，彻底消除多轮运行期 DOM 搬运。
- **核心与协议层**：
  - `js/ai-markdown.js`：纯函数 Markdown 渲染引擎，支持代码块卡片、`<think>` 思考过程折叠、GFM 表格、引用、有序/无序/任务列表、删除线、水平线及安全链接校验。
  - `js/ai.js`：统一管理 `AIStore`（含事件订阅 `subscribe`、原子刷盘 `flushNow`、跨供应商切换 `selectModel`）、`testProvider` 连通性测试、SSE 流式对话（分离正文 `onDelta` 与推理流 `onReasoning`）、模型冷却与健康台账、导航/日历指令解析与执行。
  - `js/ai-tasks.js`：带登录态的生成任务客户端，支持创建、状态筛选分页查询、取消、重试、删除与参考素材上传/安全读取。
  - `js/ai-image-api.js`：依赖注入的图片协议模块。
- **UI 专责层**：
  - `js/ui/ai.ui.js`：稳定总装配入口，按清晰依赖关系协调各子模块。
  - `js/ui/ai-chat.ui.js`：纯粹的对话控制器，支持跨供应商 `<optgroup>` 模型直切、剪贴板粘贴图片、推理折叠块流式渲染、单条消息复制/重新生成/编辑重发/朗读/删除、草稿恢复与停靠/浮动几何守卫。
  - `js/ui/ai-council.ui.js`：独立的茶话会配置弹窗与多代理（广播 / 辩论 / 圆桌）编排引擎、16 角色深度研究预设及激活状态横幅。
  - `js/ui/ai-conversation.ui.js`：会话侧栏与壳层交互，支持标题+正文全文搜索、行内快捷置顶/重命名/删除、全屏/停靠抽屉自适应。
  - `js/ui/ai-generation.ui.js`：响应式双栏创作工作室（全屏态左表单右画廊、窄停靠态紧凑单列），支持快捷画幅比例、折叠参数摘要、状态筛选、单条任务删除、剪贴板粘贴参考图与自适应轮询。
  - `js/ui/ai-media-viewer.js`：基于原生 `<dialog>` top-layer 的统一大图预览灯箱与跨源安全下载器。
  - `js/ui/ai-settings.ui.js` & `js/ui/ai-archive.ui.js`：供应商连通性测试、人设管理、历史会话与图库归档。
- **样式分工**：
  - `styles/ai-workspace.css`：工作区壳层、停靠/全屏几何、双栏创作工作室与统一灯箱。
  - `styles/ai-conversation.css`：会话侧栏、上下文栏、消息流、思考过程块、富 Markdown 与输入盒。
- **服务端（`server/ai/`）**：分离 HTTP 路由、任务执行与上游适配；SQLite 与 `media/ai` 纳入现有备份导出与多用户隔离。

## nav 接口

所有 `/api/ai/*` 接口需要当前 nav 用户的 Bearer token，返回 `Cache-Control: private, no-store`。

| 接口 | 请求／结果 |
| --- | --- |
| `POST /api/ai/tasks` | `{type, providerId, model, prompt, params, referenceIds, idempotencyKey}` → 202 任务记录 |
| `GET /api/ai/tasks?type=image&status=active&limit=30&offset=0` | 当前用户任务（按状态可选过滤）与 `activeCounts: {image, video}` |
| `GET /api/ai/tasks/:id` | 当前任务、预览、错误与结果素材 |
| `POST /api/ai/tasks/:id/cancel` | 取消队列或停止本地执行／查询，不承诺上游取消 |
| `POST /api/ai/tasks/:id/retry` | `{idempotencyKey}`；重试保存、恢复已有上游 ID 查询，或创建关联的新任务 |
| `DELETE /api/ai/tasks/:id` | 中止（如活跃）并删除任务记录，同步清理不再被其他任务引用的结果素材 |
| `POST /api/ai/assets` | `{dataUrl}` 上传图片参考素材，返回 `{id,mime,url}` |
| `GET /api/ai/assets/:id/content` | 验证所属用户与磁盘文件后返回文件，支持 Range；`?download=1` 下载 |

## 状态与恢复

任务先落库，再进入最多两个并发执行槽。状态为 `queued → submitting/running → saving → succeeded`。出错区分 `failed`、`unknown` 和 `save_failed`；用户停止为 `cancelled`。

- 浏览器关闭或刷新不影响服务端执行。恢复查询不会重新生成。
- 服务重启时恢复队列、已有异步任务 ID，以及尚未保存完的素材；同步请求无法恢复时标记结果未知，不自动重新提交。
- 前端采用自适应轮询：仅在存在活跃任务时定时拉取进度，全部完成后自动休眠并弹出完成提示。
- 图片最大 20 MiB，视频最大 200 MiB；仅接受列出的图片／视频 MIME，远程下载验证公网地址、重定向和大小。
