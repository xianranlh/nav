# 闲然导航 (Xianran Nav)

一个个人浏览器起始页，主打 **毛玻璃质感 + 可切换主题粒子** 的视觉氛围。
当前要求服务端存储：
- **🐳 Docker / Node 部署**（推荐）：自带 Node + SQLite 服务端，**业务数据存在服务器**，多浏览器 / 多机器访问同一地址看到的就是同一份数据
- **🌐 纯静态打开**：仅用于查看静态资源；没有同源 `/api/data` 时应用会停止进入主界面，避免把业务数据写入浏览器

> 当前版本：**v1.24.4** · 最近更新见下方"📅 更新汇总"

### 四象限安排

首页显示「重要且紧急 / 重要不紧急 / 紧急不重要 / 不重要不紧急」看板，合并备忘待办与日历日程，首页用紧凑摘要显示各象限数量。「展开全部」支持搜索、来源筛选、新增、编辑、完成及调整象限，待办和日历面板也提供入口。

默认把已标记或中 / 高优先级的事项视为重要，今天到期及逾期的事项视为紧急（日程按开始日期）。无日期的备忘默认为不紧急。详情可分别设定重要与紧急程度，或恢复自动判断；分类随原有服务端数据同步。

同步到日历的待办只显示一次；已完成事项隐藏。重复日程显示今天起下一次未完成的安排，勾选只完成本次。完整看板在桌面采用 2×2 布局，各象限独立滚动；窄屏通过标签切换象限。新增表单按需展开。

首页以网址导航为主：桌面将四象限摘要放在右侧，手机显示紧凑计数。星标与最近使用共用一行快捷区，完整列表可展开；天气、日历、待办、AI 和音乐等集中到「工具」，分组与导入导出集中到「管理」。所有网址分组仍保留展示。

### v1.24.4 — 星轨日历控件

- 重绘日历顶栏的月份切换、视图切换、导入导出、新建任务与关闭按钮，统一为深蓝、金色与星光线性图标语言。
- 全站弹窗、音乐和 AI 面板的关闭入口改用同一套星轨舱门式按钮，并补齐手机端固定位置、键盘焦点和减弱动画适配。
- 首页、网址过滤、搜歌、城市、会话、图库、待办和知识库共用搜索控件，统一图标、边框、聚焦状态和清除按钮；清除后保留输入焦点，手机端使用 16px 输入文字。

### v1.24.3 — 最近使用持久化与星轨桌宠

- “最近使用”扩展为 20 条并在单卡场景铺满页面；点击后立即提交服务端，刷新不再丢失记录。
- 桌宠新增可见的站岗 / 巡逻切换、三档首页尺寸、位置重置和首页快捷操作，越界位置会自动校正。
- 桌宠配置纳入服务端数据共享，设置页与预览场地升级为深蓝星轨视觉，并保留旧配置自动迁移。

### v1.24.2 — Windows EXE 与 macOS DMG

- 新增安全隔离的 Electron 桌面端，连接部署者配置的服务地址，与网页端共用账号和服务端数据。
- 新增 Windows NSIS `.exe`、macOS Universal `.dmg` 构建配置，以及双平台 GitHub Actions 发布流程。
- 顶部“下载应用”入口直接提供 EXE / DMG，PWA 安装保留为移动端和浏览器备选。

### v1.24.1 — 本机站点图标包与遮挡修复

- 修复长页面中分组快速导航条被 Flex 压缩、只露出半行按钮的问题，并加固分组头、工具栏和移动端横向溢出。
- 为“本机站点”中的 20 个导航链接加入独立星轨风格图标，覆盖控制台、认证、存储、API、对话、媒体、同步和自动化服务。

### v1.24.0 — 星轨视觉与布局优化

- 全新原创宇宙列车 / 星轨导航品牌图标，统一用于网页标题、登录页、PWA 安装包和桌宠页。
- 首页核心操作换为深蓝、星光与金色金属语言的线性 SVG 图标；本机 / 本地 / 内网站点分组自动使用“空间站”标识和星轨图标框。
- 重排顶栏、工具栏、天气卡与网址卡尺寸：宽屏天气不再被压缩，图标卡由僵硬正方形改为更适合导航的横向比例，移动端固定三列并收紧空白。

## 📲 下载桌面应用

打开你部署的站点并点击顶部 **“下载应用”**，可下载 Windows `.exe` 或 macOS `.dmg`。安装包也会发布到 [GitHub Releases](https://github.com/xianranlh/nav/releases/latest)。Android、iPhone 和 iPad 继续使用 PWA“添加到主屏幕”。

EXE、DMG 与网页版使用同一域名、同一登录账号和同一套服务端 API，因此书签、任务、日历、设置、AI 配置及服务端媒体都会继续保存在服务器 SQLite / media 目录中，无需额外配置同步地址。桌面端断网时只显示重连页，不会回退写入本地业务存储。

本地构建前通过 `NAV_APP_URL` 指定 HTTPS 站点地址，或复制 `desktop/config.example.json` 为被忽略的 `desktop/config.local.json`。构建命令：`npm run desktop:build:win`、`npm run desktop:build:mac`。GitHub Actions 使用仓库变量 `NAV_APP_URL`。推送 `v*` 标签后，GitHub Actions 会构建两个安装包并创建对应 Release。

---

## 📅 更新汇总（v1.17 → v1.19）

### v1.19.x — 🍵 茶话会多代理 + 体验细节打磨 + 项目重组

![茶话会模式 — 三个代理同时回答，每个独立彩色气泡](docs/screenshots/02-ai-council.svg)

🍵 **茶话会模式（v1.19.0）— 受 Grok Heavy / multi-agent debate 启发**
- AI 顶栏新增 **🍵 茶话会** 按钮，点开后可配置多个代理（每个 = persona × provider × model）一起对话
- **三种模式**：
  - **广播**：N 个代理并行独立回答同一个问题（互不见对方），比对不同人设/模型对同一问题的看法
  - **辩论**：第 1 轮广播 → 第 2 轮把所有 R1 答案塞进 prompt 让主持人（或全员各自）综合反驳
  - **圆桌**：1-3 轮顺序接龙，后说的能看见前说的（真正的"茶话会"氛围）
- 每条 council 消息独立气泡：彩色头像环 + 左侧 border + 顶部代理名 pill + 轮次标签
- 一个成员失败不拖垮整组（独立 try/catch + 自己的占位）
- 与生图模式互斥；启用茶话会会自动 disable 主下拉的"模型 / 角色"

![快捷键速查弹窗 — 按 ? 键触发，分四组列出所有快捷键](docs/screenshots/04-shortcuts.svg)

⌨ **快捷键速查弹窗（v1.18.6）**
- 按 `?` 或点底部 hotkey hint，弹出按主题分类的快捷键速查（导航搜索 / 编辑添加 / AI 助手 / 页面级）
- 标题与按钮区 sticky，长内容滚动不丢锚点

🛜 **离线状态横幅（v1.18.6）**
- 监听 `window.online/offline`，离线时顶部红黄渐变条提示数据同步与 AI 不可用
- 网络恢复时主动触发 `SakuraRemote.pushNow()`，本地暂存的改动一次性推上去

📥 **AI 对话导出 Markdown（v1.18.6）**
- AI 面板顶栏 **⤓ 导出**：当前会话打包成 `.md` 文件，含生图卡片→图片链接、附件图片、模型/尺寸 metadata
- 文件名 `ai-chat-YYYYMMDD-HHmm.md`

🔁 **数据同步重试（v1.18.6）**
- `/api/data` PUT 加 15s 单次超时 + 1s/3s/7s 指数退避三次重试，4xx（除 408/429）立刻放弃
- 连续 ≥3 次失败才弹 toast；恢复连接后单独提示一次"已重新连接"
- 页面卸载时 sendBeacon 兜底，最新数据不丢

🧹 **失效台账自清（v1.18.6）**
- `cooldownLedger` 过期键 / `probeStatus`（5 min error / 30 min ok）/ 孤儿 `upstreamMap` 每 5 min 自动清；页面切回前台再补一次

🎨 **页面显示优化（v1.18.7）**
- AI 顶栏 8 按钮在 420px 默认面板宽度下挤成两行 → 用容器查询 `@container aipanel`，按面板自身宽度（< 560px）自动收起文字、纯图标
- 离线横幅出现时主页 / AI 面板自动让出 42-56px 顶栏空间
- 弹窗标题 + 按钮区 sticky 固定（之前长内容滚动会丢锚点）
- `.glass-dialog .dialog-actions` 加柔和顶分隔线、AI/topbar 按钮加 :focus-visible 主题色焦点环

![添加网址简化弹窗 — 默认只显示 网址 / 名称 / 分组 三项](docs/screenshots/03-add-link.svg)

➕ **添加网址简化（v1.19.1 / v1.19.3）**
- 默认只显示 **网址 / 名称 / 分组** 3 项；图标、描述、卡片背景媒体收进"⚙ 更多设置"折叠区
- 编辑现有网址且有图标/描述/背景时自动展开，新建时收起
- 名称留空自动用 URL hostname 作为兜底（取消 required）
- 点击"更多设置"会一并展开内嵌的"卡片背景媒体"，省一次点击
- 弹窗 body 加 `overscroll-behavior: contain`，滚动到边界时不再传给主页

📂 **项目目录整理（v1.19.2）— 根目录从 30+ 文件降到 12 个**
- `js/` ← 19 个前端业务模块（app, ai, sakura, sync, auth, blog, calendar, music, weather, …）
- `deploy/` ← Dockerfile / docker-entrypoint.sh / nginx.conf.template / Caddyfile
- `scripts/` ← 启动 / 重启 / 提交脚本（start-all / start-docker / restart.command / _git-unlock-and-commit）
- `docker-compose.yml` 仍在根（保持 `docker compose up` 用户习惯）；自动同步更新 index.html script src、sw.js CORE_FILES、Dockerfile COPY、docker-compose.yml dockerfile 路径、所有脚本的 ROOT 计算

---

### v1.18.x — AI 助手大改 + 整体 UI 视觉统一

🚀 **AI 反代（解决 CORS / 524 / Cloudflare 拦截）**
- 服务端新增 `/api/ai-proxy/*` 端点，浏览器 → 本机 Node → 上游 AI（同源，无 CORS 顾虑）
- 自动判定：本机有 ai-proxy 端点就默认走反代；纯静态部署回落到直连
- 转发时伪装成主流 Chrome UA，避开 Cloudflare 对 `undici/x` 的 bot 拦截
- 上游硬超时 480s（生图）/ 100s（对话），可用 `AI_PROXY_IMAGE_TIMEOUT_MS` 调
- 504 不重试（避免双倍 100s 等待），仅对 502/503/520-523 重试

🎨 **Gemini 原生生图分支**
- 自动识别 `gemini-*-image-*` 模型，路由到 `/v1beta/models/{model}:generateContent`
- 解析 Google 原生 `candidates[].content.parts[].inlineData` 格式
- gpt-image-* / dall-e-* / imagen-* / flux-* 仍走 `/v1/images/generations`，自动选路
- 实测：4K + 高质量，gpt-image-2 / gemini-3-pro-image-preview / gemini-3.1-flash-image-preview 三模型均通

🖼 **生图结果卡片化**（借鉴 ChatGpt-Image-Studio 设计）
- 顶部胶囊：模型 / 尺寸 / 张数 / 已等待时间
- 图片网格（1 张占满 / 多张 2 列）
- 操作按钮：⬇ 下载 / ✎ 复制提示词 / ↻ 再生成
- 失败态用玫瑰色配重试按钮，加载态带 spinner + "已等待 Xs"
- 4K 选择时自动出现"⏱ 4K 渲染通常需要 3-5 分钟"提示横幅

🔬 **模型可用性台账**
- 模型下拉每条选项前显示 `✓ 可用 / ❄ 冷却中 / ⚠ 出错 / · 未测` 前缀
- chat / generateImage 完成后自动更新台账
- 探测按钮（🔍）逐个发 1-token 探针扫一遍模型列表
- 30 秒自动衰减"X 分钟前"等相对时间

🪟 **AI 面板可拖动 + 可调大小**
- 标题栏拖动 → 改 top/left
- 右下角原生 `resize: both` 手柄 → 改宽高
- 几何 (top/left/width/height) 持久化到 localStorage
- 右键标题栏可复位
- 移动端自动回退到全屏占位

🎭 **整体 UI 视觉统一**
- 头部按钮全部改成"图标+中文胶囊"，移动端 ≤480px 自动隐藏文字
- 气泡圆角节奏：assistant 18px+左下尖角 6px、user 18px+右下尖角，user 用 accent 渐变 + 阴影
- 思考动画移入气泡（三点跳动），不再占顶部 tip 行
- 数据管理面板从挤压表格改成卡片行布局
- 主页空状态引导卡（无分组时）：📚 + 4 个引导按钮 + kbd 风格快捷键提示
- 主页底部快捷键 hint 包成玻璃胶囊 + `<kbd>` 样式

🛟 **错误翻译表**
- "An error occurred while processing your request" → "提示词内容过多 / 分辨率太高，请..."
- "no images generated... model may have refused" → "模型检测到敏感内容拒绝了请求"
- "not supported model for image generation" → "上游不接受当前模型用于图片生成，建议切到..."
- "上游返回空响应" / "上游返回了 HTML" → 中转配错或被前置拦截
- 错误消息会从当前 provider 的 models 列表里挑出"看起来像图片专用模型"的候选给用户选

🏷 **可编辑站点标题**
- 设置 → 🏷️ 站点信息 → 自定义"页面标题"
- 同步更新浏览器 tab 标题和登录页大标题
- 留空恢复默认 "闲然导航"

🔒 **localStorage 防御**
- bundle 被序列化成 `null` 后 apply 时不再写字面量字符串 `"null"` 污染 localStorage
- AI Store load 严格校验 messages 必须是数组，避免被坏数据顶成 null 引发崩溃

---

![首页 — 玻璃面板 + 樱花粒子 + 天气卡 + 即将到来 + 空状态引导](docs/screenshots/01-home.png)
*🏠 首页：搜索栏 / 顶部工具按钮 / 天气卡 / 即将到来日历 / 还没有任何分组的引导卡 ·  Service Worker 缓存 + PWA 可装*

---

## ✨ 功能

### 视觉 & 氛围
- 🌸 **Canvas 动画背景**：樱花、星光、梧桐叶、Q 版糖果星星与无粒子模式；数量 / 速度可调，页面隐藏自动暂停，自动尊重 `prefers-reduced-motion`。
- 🧊 **玻璃材质面板**：模糊 / 透明度 / 饱和度全部可调；输入框/时钟/按钮做了柔化处理。
- 🖼 **背景图系统**：
  - **🎞 服务端上传**（图片 / GIF / MP4 / WebM，文件落到服务器 media 目录）
  - **单张图片/视频 URL**（`.mp4 / .webm / .mov / .ogv` 自动按视频循环播放）
  - **多图轮播**（自定义间隔）
  - **Bing 每日壁纸** / **随机壁纸 API**
  - 可叠加 **暗色遮罩** 和 **背景模糊** 以提升内容可读性
  - 内置"二次元 / 风景 / Bing"预设 URL
  - 切换时采用双层 fade 过渡，不会突兀
- 🎨 **完全自定义外观**：
  - **四套首页主题**：樱粉、Q 版二次元、暗夜极简、复古纸质
  - **主色调**调色板（整站强调色会同步变化）
  - **字号**（小/中/大）、**圆角**（方正/适中/圆润）、**卡片密度**（紧凑/常规/宽松/超紧凑图标墙）
  - 亮色 / 暗色 / 跟随系统

### 组件 & 交互
- 🔎 **多引擎搜索栏**：百度 / Bing / Google / DuckDuckGo / 知乎 / GitHub / MDN。
- 🔍 **卡片快速过滤框**：实时按名称/URL 筛选已添加网址，找站神器。
- 💬 **一言 API**：12 种分类（诗词 / 动漫 / 哲学...），点击刷新，可关闭。
- ⏰ **智能时钟问候**：根据时间段（早/午/晚/深夜）切换问候语。
- 🧩 **分组 + 卡片**：
  - 添加 / 编辑 / 删除 / **跨组拖拽排序**
  - **整组拖拽重排**（从分组头部拖动）
  - **分组折叠**（点击 ▾ 按钮）
  - 双击卡片编辑、右键快速菜单
- 🔐 **登录保护**：7 天免登录，token 带防篡改指纹。

### 🤖 AI 助手
- 🔌 **多供应商管理**：兼容任意 **OpenAI Chat Completions** 协议的服务
  - 内置预设：**OpenAI / DeepSeek / Kimi / Ollama（本地）**
  - 一键 **自动拉取可用模型列表**，随时在聊天面板下拉切换
  - 每个供应商独立保存 API Key / Base URL / 默认模型
- 🛡 **本机 AI 反代**（v1.18+）：服务端 `/api/ai-proxy/*` 转发上游请求，浏览器 → 同源代理 → 上游，**绕开 CORS / 524 / Cloudflare 拦截**；自动判定，纯静态部署自动回落直连
- 🎨 **OpenAI + Gemini 双协议**（v1.18+）：模型名匹配 `gemini-*-image-*` 自动改走 Google 原生 `/v1beta/models/{model}:generateContent`，其它走 OpenAI `/v1/images/generations`
- 🔬 **模型可用性台账**（v1.18+）：模型下拉每条前缀 `✓/❄/⚠/·` 显示最近一次状态；🔍 探测按钮逐个发 1-token 探针扫一遍
- 🎭 **角色/人设系统**：内置"导航管家 / 技术导师 / 自由聊天"，支持无限添加自定义 System Prompt
- 🪪 **个人签名**：可在 AI 设置里填你的身份 / TG 链接 / 联系方式，自动附加到每次对话
- 💬 **流式输出**：逐字打印，随时 ■ 中止；assistant 气泡里有动态思考动画
- 🖼 **Vision 图片输入**：上传 / 粘贴 / 拖拽图片给 AI 分析（自动转 base64）
- 📄 **文本文件附件**：`.txt / .json / .md / .html / .csv` 自动随消息上传（含书签 HTML 让 AI 帮你分类）
- 📐 **Markdown 渲染** + **内联预览**：AI 回复中的 `https://xxx.png/.mp4` 等链接自动渲染为可点击放大的图片 / 视频播放器 / 音频播放器
- 🛠 **导航指令协议**：AI 可以输出 `nav-action` JSON 代码块请求添加/删除/重命名/移动 链接与分组 —— 用户点击 **"✅ 应用"** 后一次性生效，支持预览 & 忽略
  - 示例：上传一份书签截图，AI 读图 → 输出一组 `add_link` 指令 → 点一下"应用"就自动分类到导航页
- 💾 **会话持久化**：最近 200 条消息本地保存，刷新不丢
- 🌈 **建议气泡**：面板空态下一键发送常用指令
- 🪟 **可拖动可调大小面板**（v1.18+）：标题栏拖动改位置，右下角原生 resize 手柄改宽高，位置/尺寸 localStorage 持久化，右键标题栏复位
- 🍵 **茶话会多代理对话**（v1.19+）：让多个代理（每个 = persona × provider × model）一起回答同一问题
  - **广播模式**：N 个代理并行独立回答，互不见对方
  - **辩论模式**：第一轮广播 → 第二轮综合反驳（参考 multi-agent debate 论文，准确性提升明显）
  - **圆桌模式**：1-3 轮顺序接龙，后说的能看见前说的发言
  - 每条 council 消息独立彩色气泡：头像 emoji + 左侧 border + 顶部代理名 pill + 轮次标签
  - 一个成员失败不拖垮整组；与生图模式互斥
- 📥 **AI 对话导出**（v1.18+）：⤓ 按钮一键打包当前会话成 Markdown 文件，含生图卡片图片链接、附件图片、模型/尺寸 metadata

### 🎨 AI 生图

![生图卡片 — 模型/尺寸/质量/张数/耗时胶囊 + 4 张结果网格 + 下载/复制/再生 操作 + 双协议示意](docs/screenshots/05-image-gen.svg)

- 🎨 **生图模式**：点头部 🎨 按钮切换，请求改走 `/images/generations` 或 Gemini 原生路径
- 📐 **预设尺寸 + 自定义**：1024×1024 / 1024×1536 / 2048×2048 / 3840×2160 (4K) / 任意 W×H
- 🎚 **质量档位**：auto / low / medium / high / standard / hd
- 🃏 **卡片化结果**（v1.18+）：胶囊元数据（模型 / 尺寸 / 耗时）+ 图片网格 + 下载/复制提示词/再生成 操作
- ⏱ **4K 提示**：选 ≥2K 自动出现"4K 渲染通常需要 3-5 分钟"提示横幅；server proxy 上游超时 480s
- ❌ **错误友好翻译**：常见错误（不支持的模型 / 提示词过多 / 触发安全过滤 / 配额不足 / 网关超时）翻译成可操作中文，并自动从 provider 模型列表里推荐合适候选

### 📅 日历 & 任务（新！）
- 🗓 **月视图** + **列表视图**（未来 3 个月按天分组）+ 当日任务侧栏
- 🔁 **可编辑重复任务**：
  - 不重复 / 每天 / 每周（可勾选星期几）/ 每月 / 每年
  - 自定义 **间隔**（每 2 周、每 3 个月…）
  - 可设 **结束日期**
- ⏰ **实时倒计时**：`还有 3 天 12 小时`、`还有 15 分 32 秒`，逐秒刷新；过期显示红色
- 🌸 **首页卡"即将到来"**：展示最近 5 个任务 + 实时倒计时，一眼掌握节奏
- 🔔 **桌面通知提醒**：支持提前 5/15/30 分钟 / 1 小时 / 1 天（需授权）
- ✅ **完成 / ↶ 还原 / ⊘ 跳过本次**：重复任务每次发生都可独立处理，不影响其他次
- 🎨 任务六色标签，与玻璃面板主题一致
- 🔢 头部 **📅 按钮** 显示今天未完成任务数徽章（红点角标）
- 💾 数据通过同源 `/api/data` 写入服务端 SQLite

### ⚡ 快捷区（新！）
- 🔎 **搜索下拉联想**：输入关键字自动弹出
  - **本地书签匹配**（按名称 / URL / 描述命中）
  - **远端建议**：DuckDuckGo AC（CORS 友好）+ 百度 JSONP 备用
  - ↑↓ Enter 键盘操作，本地结果点击直接打开，远端结果自动填入搜索框
- ⚡ **最近使用卡**：首页自动列出最近点击的 10 个链接，按时间降序
- ⭐ **置顶星标**：卡片悬停显示 ☆，一键置顶到组首，`★` 高亮标识
- 📊 **点击统计**：每次点击自动打点 `clickCount` / `lastClickAt`（可用于未来智能排序）

### 🎵 音乐播放器（新！）
- 🔍 **洛雪式搜索**：`Alt + F` 或面板上的搜索按钮，按酷我 / 酷狗 / 网易 / QQ / 咪咕 / 聚合搜歌，双击即播
- 🧩 **自定义音源**：自行导入洛雪 `.js` 脚本，或接入 HTTP 音源 API（洛雪 API Server / Query 风格）。播放器不内置任何破解源
- 🎞 **AIMP / M3U / PLS**：导入桌面播放列表；远程 http 曲目进列表，本地 Windows 路径会跳过并提示改用上传
- 📥 **导入本地音频**：mp3 / m4a / flac / wav / ogg / aac / opus，支持多选与**拖拽**导入
- 💾 文件本体上传到服务端 `media/music`，刷新 / 换浏览器不丢
- 🎤 **LRC 歌词**：为任意曲目附加 `.lrc` 文件；或将同名 `.lrc` 与音频一起拖入自动匹配；逐行高亮 + 居中滚动
- 歌词获取成功后按歌曲、账号和渠道自动保存，刷新或服务重启后可直接读取；在播放器的「歌词渠道」切换网易云、酷我、LRCLIB 和支持歌词的已启用音源，各版本分别保留；「重新获取」更新所选渠道，失败时保留已有歌词。
- 📊 **频谱可视化**：Web Audio `AnalyserNode` → canvas 柔和光带，跟随节奏起伏
- 🔁 播放/暂停 / 上一首/下一首 / 随机 / 单曲循环 / 列表循环
- 播放地址由已启用音源并行解析，并提前查找匹配的备用歌曲；成功地址短时缓存，并预取下一首地址。切歌或取消播放会中止旧请求，失效地址自动换源重试；准备播放期间可点击播放按钮取消。
- 当前歌曲、下一首及悬停准备的曲目会提前加载音频元数据，播放时直接接用准备好的播放器；随机播放的下一首也会提前准备，长歌曲播放期间自动更新过期的下一首。后台最多保留两首候选曲目；跨平台匹配保存七天，更新播放地址和服务重启后可直接复用。GD 校时在服务启动时准备，失败后短暂延后重试，避免每次播放重复等待。
- 🎚 音量滑杆 + 进度条（可拖动）
- ⌨️ 快捷键：`Alt + M` 打开面板，`Alt + F` 打开搜索，面板内按 `空格` 播停，`Esc` 关闭
- 📌 浮动按钮在左下，与 AI（右下）左右呼应；播放时按钮显示动态波纹

### 🔊 AI 语音能力（新！）
- 🎙 **语音输入**：AI 输入框 / 任务标题都带麦克风按钮（v1.4.0 已有）
- 🔊 **语音朗读**：AI 的每条回复右下角 🔊 按钮，一键朗读；自动检测中英文挑声音；播放中波动动画

### 📡 博客 RSS + 静态站导出（新！）
- 📡 **RSS 2.0** XML：一键导出 `sakura-blog.rss.xml`，可被 Feedly / Inoreader / 任何 RSS 阅读器订阅
- 💾 **静态博客站**：一键导出 **.zip 压缩包**，包含：
  - `index.html`（博客首页，列出所有文章）
  - 每篇文章一个独立 HTML 文件（带樱花主题样式 / 深色模式适配）
  - `style.css` 共享样式
  - `rss.xml`
- 🛠 **零依赖 ZIP**：自己实现 STORE（无压缩）格式 + CRC32，不依赖任何库即可生成合法 zip
- 🌐 **开箱部署**：解压 zip 后扔到 GitHub Pages / Netlify / Vercel / Nginx 静态目录，就是一个博客网站

### 🌦 天气 × 任务联动（新！）
- 📅 任务行末自动显示 **当天天气胶囊**：🌧 32° · **记得带伞**（雨/雪）、🔥 注意防晒（≥32°）、🧣 注意保暖（≤0°）
- 🔔 **桌面通知文案自动注入天气**：
  > 🌸 户外跑步  
  > 📅 明天 14:00  
  > 🌧 中雨 18~24°，记得带伞 ☂

### ☁ 天气卡 · 多城市 + 日程联动
- 🌤 **首页天气卡片**：当前温度 / 体感 / 湿度 / 天气描述 + **未来 7 天预报**
- 🏙 **多城市天气**（新！）：在设置里搜索中国城市（支持中文 / 拼音 / 英文），一键添加；卡片顶部显示各城市小 tab，点击切换查看，**双击设为主城市**（日历/通知联动用）
- 🗺 **自动定位**（IP）/ **浏览器精确定位** 二选一，同时存在
- ⚡ 所有城市 **并行拉取**，首次加载有 loading 骨架态
- 🔄 1 小时缓存，点 ↻ 强制刷新全部
- 📆 **日历月视图显示当天天气图标**（雨雪一目了然，不用点进去）
- 🔓 零 API Key：使用 [Open-Meteo](https://open-meteo.com/) 免费服务（含 Geocoding 城市搜索）

### 🔁 多端同步（新！）
- 🌐 **WebDAV**：兼容坚果云 / Nextcloud / InfiniCloud / 自建 webdav
- 🐙 **GitHub Gist**：填个 Token 就能同步（首次自动创建 Gist，记下 ID 后续沿用）
- 💾 **本地 JSON 备份 / 还原**：一键导出全量数据（导航 + 设置 + 博客 + 日历 + AI 配置）
- 🪄 **自动同步**：开启后，任何数据变更 30 秒防抖后自动上传
- 🔐 **AI Key 保护**：默认不上传 AI API Key，勾选后才包含；WebDAV 密码和 Gist Token 始终从云端同步文件剥离。本地 JSON 与整库备份包含敏感信息，应私下保存

### 🗓 iCal (.ics) 导入导出（新！）
- ⇩ 一键导出 **标准 iCalendar** 文件（含 **VEVENT / RRULE / VALARM**）
- ⇧ 支持从 **Apple 日历 / Google 日历 / Outlook** 导出的 `.ics` 直接导入
- 🔁 RRULE 支持 `DAILY` / `WEEKLY` + `BYDAY` / `MONTHLY` / `YEARLY` + `INTERVAL` + `UNTIL` + `COUNT`

### 📊 完成度统计（新！）
- 日历面板 **"统计"Tab** 一览：
  - 本周 / 本月 **完成率**（饼状百分比）
  - 🔥 **连续打卡** 天数（任务全部完成计作一天）
  - 任务总数 + 累计完成次数
  - **近 30 天完成度趋势柱状图**（SVG 绘制，无任何依赖）

### 🎙 语音输入（新！）
- 任务标题 / AI 输入框旁带 🎙 按钮
- 基于浏览器 **Web Speech API**，中文识别，实时转写
- Chrome / Edge 支持最好；不支持的浏览器按钮会灰置

### 🤖 AI × 日历联动（新！）
- AI 现在可以直接读到 **今天的日程 / 即将到来的任务 / 当前时间**
- 指令协议新增 `add_task` / `delete_task` / `update_task` / `complete_task`
  - 说"帮我每周一三五早上 7 点晨跑" → AI 输出一条 `nav-action` → 一键应用
  - 说"把今天的会议改到明天下午 3 点" → AI 返回 `update_task`

### 📝 博客系统（新！）
- 📰 **本地博客**：写文章、打标签、上封面、发布 / 草稿
- 🔎 **标签筛选 + 全文搜索**
- 🧾 **Markdown 渲染**：与 AI 共用渲染器，支持代码块 / 图片 / 链接 / 引用 / 列表
- 👁 **编辑器实时预览**
- 🔑 **后台管理模式**：切换后显示"写文章"/"删除"/"草稿"，普通模式只显示已发布内容
- 🤝 **AI 帮你写**：编辑器一键让 AI 帮写草稿
- 💾 数据存储在 `localStorage["sakura_nav_blog_v1"]`

### 数据 & 兼容
- 📚 **批量导入浏览器书签**（`bookmarks.html` Netscape 格式，Chrome / Edge / Firefox 通用）
  - 可选 **保留文件夹为分组** / **自动获取图标** / **URL 去重合并**
- 📤 **导出**：
  - **JSON 备份**（含所有设置）
  - **浏览器书签 HTML**（反向兼容，可在 Chrome/Edge 里重新导入）
- 🖼 **自动获取 favicon**：多级回退（站点 → Google → DuckDuckGo → Yandex）+ 彩色字母占位。
- 📴 **PWA 离线可用**：已注册 Service Worker，核心资源 SWR 缓存，可"添加到桌面"。
- ⌨️ **键盘快捷键**：
  - `/` 聚焦搜索 · `Ctrl/⌘ + K` 新建链接 · `E` 编辑模式 · `Esc` 关闭菜单
  - `Alt + A` 打开 / 关闭 AI 助手 · `Alt + M` 打开 / 关闭音乐播放器（面板内 `空格` 播/停）
  - 空白处 **粘贴 URL** → 直接打开"添加"弹窗

---

## 🚀 使用

1. 下载本仓库文件夹，复制 `.env.example` 为 `.env`。
2. 在 `.env` 设置 `INITIAL_ADMIN_USERNAME` 和自行生成的至少 12 位 `INITIAL_ADMIN_PASSWORD`，使用 Docker Compose 启动（见下文）。空库缺少初始密码会拒绝启动。
3. 使用自己配置的账号登录。登录会话由服务端签发，默认 7 天，保持登录为 30 天。
4. 点击右上角 **⚙ 设置** 调整首页、背景、主题等；可导入浏览器书签。
5. 在 **设置 → 账号与安全** 修改账号与密码，保存后重新登录。初始化环境变量只对空库生效，不能用来重置已有账号。

业务 API 必须登录；用户名、登录凭据哈希、会话及 AI 配置保存在私有 SQLite 数据库。必须通过 HTTPS 保护登录请求，登录哈希也属于敏感凭据。

### 从浏览器导出书签

- **Chrome / Edge**：`⋮` → `书签` → `书签管理器` → `⋮` → `导出书签`
- **Firefox**：`书签` → `管理书签` → `导入和备份` → `导出书签为 HTML`

---

## 🐳 Docker 部署

项目自带 `Dockerfile` + `docker-compose.yml` + `nginx.conf`，**镜像仅 ~20 MB**，一条命令即可启动。

### 方式一：docker compose（推荐）

```bash
# 克隆项目（或自行放到服务器任意目录）
git clone <your-repo-url> xianran-nav
cd xianran-nav

# 一键启动（后台运行）
docker compose up -d

# 访问
curl http://localhost:18080      # 或浏览器打开
```

默认监听 `18080` 端口，要改端口只需编辑 `docker-compose.yml` 里的 `"18080:80"`（或通过环境变量 `HOST_PORT` 覆盖）。

常用指令：

```bash
docker compose logs -f xianran-nav     # 查看日志
docker compose down                   # 停止并移除容器
docker compose up -d --build          # 代码更新后重新构建
docker compose restart xianran-nav     # 只重启
```

### 方式二：纯 docker 命令

```bash
docker build -f deploy/Dockerfile -t xianran-nav:latest .
docker run -d \
  --name xianran-nav \
  --restart unless-stopped \
  --env-file .env \
  -e DATA_DIR=/data/xianran-nav \
  -v ./data:/data \
  -p 18080:80 \
  xianran-nav:latest
```

### 方式三：开发模式（挂载源码热更新）

如果你想边改代码边刷新，不想每次都重建镜像，取消 `docker-compose.yml` 里 `volumes` 注释：

```yaml
volumes:
  - .:/usr/share/nginx/html:ro
  - ./nginx.conf:/etc/nginx/conf.d/xianran-nav.conf:ro
```

然后 `docker compose up -d`，改 `app.js` / `styles.css` 等直接保存就生效。

### 方式四：自动 HTTPS（有域名时）

项目附带 `Caddyfile`，Caddy 会自动申请 Let's Encrypt 证书：

1. 把你的域名（例如 `nav.example.com`）DNS A 记录指向服务器公网 IP
2. 确保服务器 `80` / `443` 端口对公网开放
3. 编辑 `docker-compose.yml`：
   - 取消 `caddy` 服务段的注释
   - 把 `xianran-nav` 服务的 `ports` 改成只监听内部（例如删掉 `ports` 部分，让 Caddy 反代即可）
   - 设置 `DOMAIN=nav.example.com` 和 `EMAIL=you@example.com`
4. `docker compose up -d`

几分钟后你的域名就能直接 HTTPS 访问，零配置。

### ⚠ 为什么建议用 HTTPS？

浏览器要求 **HTTPS**（或 localhost）才能启用这些能力：

| 能力 | 依赖 |
|------|------|
| PWA 安装 / 离线缓存 | ✅ Service Worker 需 HTTPS |
| 📅 桌面通知 | ✅ `Notification` 需 HTTPS |
| 🎙 语音输入 | ✅ `SpeechRecognition` 需 HTTPS |
| 🗺 浏览器精确定位（天气） | ✅ `Geolocation` 需 HTTPS |
| 📋 剪贴板 API（复制 URL） | ⚠ 需 HTTPS（否则走兼容模式） |

内网 / 本机用 HTTP 也能跑，但 IP 定位 / DuckDuckGo 联想这些外部 API 在混合内容策略下可能失败。**上线请用 HTTPS**。

### 🔐 部署后的第一件事

项目没有通用默认密码。初次部署自行设置管理员密码；从旧版升级后，在 **设置 → 账号与安全** 更换曾出现在旧代码或文档中的密码。

---

## 📂 项目结构

> v1.19.2 起整理为分类目录：`js/` 业务模块、`deploy/` 部署文件、`scripts/` 启动脚本，根目录只保留入口与文档。

```text
nav/
├── index.html              # 页面骨架（入口）
├── styles.css              # 玻璃 / 樱花 / 背景层 / 布局 / AI 面板视觉统一层
├── sw.js                   # Service Worker（离线缓存，必须根 scope）
├── manifest.json           # PWA 元数据（可安装为桌面应用）
├── docker-compose.yml      # docker compose 入口（→ deploy/Dockerfile）
├── package.json            # 仓库脚本别名（npm run dev / docker:up / test ...）
├── README.md / LICENSE / .env.example / .gitignore
│
├── js/                     # 全部 19 个前端业务模块 ⭐
│   ├── app.js              # 主应用（数据、渲染、设置、AI/Blog/Cal/Weather/Sync/Music UI 粘合）
│   ├── ai.js               # AI 助手核心（供应商 / 流式 / 双协议生图 / 茶话会多代理）
│   ├── sakura.js           # 樱花 Canvas 粒子系统
│   ├── sakura-remote.js    # 服务端模式状态控制 + localStorage hook + 同步重试
│   ├── sakura-media.js     # 媒体上传客户端（背景 / 音乐 / 歌词 → /api/media）
│   ├── auth.js             # 登录鉴权 / 7 天会话 token
│   ├── bookmarks.js        # 书签解析 / favicon 多级回退
│   ├── blog.js             # 博客系统（数据模型 + CRUD）
│   ├── calendar.js         # 日历 & 重复任务（规则引擎 / 倒计时 / 通知 / iCal）
│   ├── music.js            # 音乐播放器（服务端媒体 + LRC + Web Audio 频谱）
│   ├── music-lx.js         # 洛雪搜索弹窗 + 自定义音源 / AIMP 导入
│   ├── weather.js          # 天气（Open-Meteo + IP/浏览器定位）
│   ├── suggest.js          # 搜索下拉联想（本地 + DuckDuckGo + 百度 JSONP）
│   ├── progress.js         # 通用进度面板（NavProgress）
│   ├── exporter.js         # 博客 RSS + 静态站 + 无依赖 ZIP 打包器
│   ├── idb.js              # 浏览器遗留 IndexedDB 迁移 / 清理助手
│   ├── sync.js             # 多端同步（WebDAV + GitHub Gist + 本地备份）
│   ├── homepage-theme.js   # 视觉主题注册表（樱粉 / Q 二次元 / 暗夜 / 复古纸质…）
│   ├── homepage-layout.js  # 首页布局规则
│   └── storage-inspector.js # 设置 → 数据管理面板
│
├── server/                 # Node API
│   ├── index.js            # Express（业务 SQLite + 媒体上传 + AI 反代）
│   ├── database.js         # better-sqlite3 封装：app_data / media_files / ai_settings
│   └── package.json
│
├── themes/                 # 主题 CSS（sakura / q-anime / dark-minimal / paper）
│
├── deploy/                 # 部署文件 🐳
│   ├── Dockerfile
│   ├── docker-entrypoint.sh
│   ├── nginx.conf.template
│   └── Caddyfile           # 可选 HTTPS 反代
│
├── scripts/                # 一键启动 / 重启 / 提交脚本 🛠
│   ├── start-all.sh        # macOS / Linux 本地开发
│   ├── start-all.bat / .ps1 # Windows 本地开发
│   ├── start-docker.bat / .ps1 # Windows 一键 docker compose up
│   ├── restart.command     # macOS 一键重启（kill 18080 占用 → start-all.sh）
│   ├── _git-unlock-and-commit.command  # 一键 commit + push（绕开 .git/index.lock 权限）
│   └── _smoke.ps1          # 简易冒烟测试
│
├── tests/                  # node:test 单测
├── docs/                   # 设计稿与历史决策
└── data/                   # 部署后由 Node / Docker 自动创建（运行时）
    ├── sakura.db           # SQLite 主库
    └── media/{bg,music,lrc} # 上传的媒体文件
```

### 🛡 服务端 API 概览（`server/index.js`）

| 端点 | 作用 |
| --- | --- |
| `GET /api/data` / `PUT /api/data` | 业务 bundle 整包读写（导航/设置/博客/日历/AI/音乐/天气/同步） |
| `GET /api/ai-settings` / `PUT /api/ai-settings` | AI 配置独立存储（不进 bundle） |
| `GET /api/inventory` / `GET /api/storage-stats` | 数据管理面板用的存储清单与统计 |
| `GET /api/data/key/:key` / `DELETE /api/data/key/:key` | 单个 bundle key 的下载与删除 |
| `POST /api/media/{bg,music,lrc,pet}` | 媒体文件上传；宠物仅允许 PNG/JPEG/WebP、最大 5 MiB |
| `GET /api/media/file/:cat/:filename` | 媒体文件直链读取 |
| `DELETE /api/media/file/:cat/:filename` | 媒体文件删除 |
| `GET /api/export` / `POST /api/import` | 整包 ZIP 备份导出 / 一键导入 |
| `GET/POST/PATCH/DELETE /api/music/sources` | 用户导入的洛雪脚本 / HTTP 音源（按账号隔离，不内置破解源） |
| `GET /api/music/search` / `url` / `lyric` | 曲库搜索 + 向已导入音源要直链 / 歌词 |
| `GET /api/music/lyric/sources` | 当前歌曲可用的歌词渠道；`lyric` 支持 `lyricSourceId` 指定渠道、`fresh=1` 重新获取，默认读取已保存版本 |
| `GET /api/music/stream/:ticket` | 同源音频代理（短时票据，给 `<audio>` 播） |
| `POST /api/music/playlist/parse` | 解析 AIMP / M3U / PLS 播放列表 |
| `* /api/ai-proxy/*` | **AI 反代**（v1.18+）：浏览器 → 同源 → 上游 AI |
| `GET/POST/PATCH /api/knowledge/*` | Obsidian Vault 状态、检索、笔记、最近访问、固定项、附件代理与索引重建 |

`/api/ai-proxy/*` 通过 `X-Sakura-Target-Base` / `X-Sakura-Target-Auth` 头指定上游和鉴权，
带 Chrome UA + accept-language 转发，超时 100s（对话）/ 480s（生图），
监听 `res.on("close")` 自动 abort 上游避免 zombie。

---

## 🧭 数据存储

项目现在采用 **服务端必需** 的存储策略：业务数据必须写入同源 `/api/data` 背后的 SQLite；没有服务端 API 时，前端会阻止业务键写入浏览器并停在错误页。

### 🐳 服务端模式（推荐：Docker / Node 同源部署，**多端共享**）

只要访问的页面同源能命中 `/api/data`（见 `docker-compose.yml` + `nginx.conf.template`），前端会启用服务端模式：所有业务数据都存到服务端 SQLite，不再进浏览器 `localStorage`。这意味着不同浏览器、不同机器访问同一个部署地址，看到的是同一份数据。

- 业务数据库：`<DATA_DIR>/sakura.db`（默认 `./data/xianran-nav/sakura.db`，宿主可见）
  - 表 `user_data`：每账号一份整包 JSON（导航 / 设置 / 日历 / 聊天记录 / 天气 / 音乐元数据 / 同步配置）；旧 `app_data` 仅保留作迁移源
  - 表 `user_ai_settings`：按账号保存 AI 供应商配置
  - 表 `media_files`：已上传媒体元数据
- 媒体文件：`<DATA_DIR>/media/bg/*`、`<DATA_DIR>/media/music/*`（背景图 / 音乐走服务端，刷新/换浏览器均可见）
- 鉴权：业务 API 需要登录会话；可选 `SAKURA_API_KEY` 仅供运维脚本使用，权限等同用户 #1。nginx 透传浏览器会话，不注入管理员密钥。
- 浏览器遗留迁移：服务端空库首次启动时，会把旧 `sakura_*` 业务键读入内存并上传到 SQLite；上传成功后会清掉这些浏览器遗留键
- 多端条件保存：`GET /api/data` 返回 `ETag`；`PUT` 须携带 `If-Match`，卸载时的 `POST` 在 JSON 的 `_syncRevision` 字段携带同一版本。缺少版本返回 428，旧版本覆盖返回 409。同一内容的重试不会重复覆盖，保存时间和服务端知识库配置不参与版本比较。
- 同一账号发生保存冲突时，本页暂停同步并保留内存中的改动。先通过提示条导出本页私有备份，再加载服务器最新数据；需要保留的本页修改可对照备份补回。旧版已打开页面须重新加载才能继续保存。

**仍保留在浏览器本机的只有登录态：**
- `sakura_nav_token_v1`：登录会话 token（每台机器单独登录，不作为业务数据同步）
- `sakura_nav_auth_cred_v1` 不再作为浏览器本地数据保存；服务端模式下它会随 bundle 进入 SQLite

> 设置面板底部有 **"清空所有数据"** / **"存储一览"**：在服务端模式下会显示 SQLite 库体积与媒体目录占用。

### 🌐 无服务端 API 时

页面无 `/api/data`、鉴权失败或 API 不可达时，应用会显示"服务端存储不可用"，不会进入主应用，也不会把导航、设置、日历、博客、AI、天气、同步配置、音乐元数据写入浏览器 `localStorage`。背景/音乐文件上传也不会写入 IndexedDB。

### 📚 Obsidian Vault 接入（v1.25 开发中）

服务端已提供 Obsidian 只读接入底座：按账号扫描 Vault、建立 SQLite FTS5 索引，并提供状态、搜索、标签、笔记、最近访问和手动重建 API。Vault 仍是唯一事实源，导航数据库里的索引可以随时删除并重建。

单用户 Docker 示例：

```env
OBSIDIAN_ENABLED=true
OBSIDIAN_VAULT_HOST_PATH=/srv/obsidian/MyVault
OBSIDIAN_SINGLE_USER_ID=1
OBSIDIAN_WRITE_ENABLED=false
```

重建容器后，宿主 Vault 会只读挂载到 `/vaults`。多用户部署不要设置 `OBSIDIAN_SINGLE_USER_ID`，而是在挂载目录内准备 `user-1`、`user-2` 等子目录。Syncthing、Git、rclone、NAS 或其他 Vault 同步方式由部署者管理；闲然导航不实现 Obsidian Sync。

接口与安全规则详见 [`docs/contracts/obsidian-nav-integration.md`](docs/contracts/obsidian-nav-integration.md)。首页“知识库”已接入星穹知识舱，支持状态、搜索、最近、固定、标签、安全结构化 Markdown、Wiki 出链/反链与登录态附件代理。原始 HTML、`javascript:` 链接和危险 SVG 会被阻止；普通图片与 PDF 校验后流式返回。Obsidian 桌面深链接与可选 Inbox 写入安排在后续 Wave。

桌宠现已使用 v3 服务端配置：双击角色打开最多 4 项的快捷星轨，长按或右键可切换站岗/巡逻、静音对白、临时隐藏或进入设置；单击、双击、长按和拖动互斥，窄屏会自动采用安全站岗布局。

---

## 🔒 隐私

导航、任务、设置、AI 配置和聊天记录保存到部署者管理的服务器 SQLite，上传媒体保存到服务器媒体目录。浏览器保留登录会话，业务数据在页面内存中使用；未成功保存的改动关闭页面后可能丢失。JSON 与整库备份可能包含密钥和同步凭据，应私下保存。

启用天气、favicon、AI、音乐或云端同步时，相应服务会收到请求所需的数据。favicon 可通过公开的 Google / DuckDuckGo / Yandex 图标服务获取；AI 请求发送到你配置的供应商。

部署更新使用 `docker compose up -d --build`；完成后运行 `npm run check:deployment`，核对容器中实际部署的前后端文件是否与当前工作区一致。更新前备份 SQLite 和媒体，保留旧镜像以便回滚。`npm test` 覆盖 `tests/` 与 `server/` 下的 JavaScript 测试，`npm run test:privacy` 检查源码发布隐私规则。

---

## 🛣 后续可迭代方向

- [x] 一言 API（hitokoto）
- [x] 分组折叠 + 整组拖拽
- [x] 背景图轮播 / Bing / 随机壁纸
- [x] 导出为浏览器书签 HTML
- [x] PWA 可安装、离线可用
- [x] 完全自定义样式（主色、字号、圆角、玻璃参数）
- [x] **AI 助手：多供应商 / 模型切换 / Vision / 文件上传 / 指令式修改导航**
- [x] **本地博客系统：Markdown、标签、后台管理、AI 辅助写作**
- [x] **日历 & 重复任务：月视图 / 倒计时 / 桌面通知**
- [x] **天气卡片（Open-Meteo 免费 API）+ 日历月视图天气图标**
- [x] **多设备同步：WebDAV + GitHub Gist + 本地 JSON 备份**
- [x] **iCal (.ics) 双向导入导出（支持 RRULE）**
- [x] **完成度统计（本周 / 本月 / 30 天趋势 / 连续打卡）**
- [x] **AI × 日历联动（add_task / update_task / delete_task）**
- [x] **语音输入（Web Speech API）**
- [x] **搜索建议下拉联想（本地 + DuckDuckGo + 百度）**
- [x] **收藏置顶 + 最近使用卡**
- [x] **博客 RSS 订阅 + 静态站导出（无依赖 ZIP）**
- [x] **AI TTS 朗读回复（speechSynthesis 中英自动选音）**
- [x] **天气 × 任务智能联动（雨雪/高温/低温提示 + 通知文案注入）**
- [x] **多城市天气（中国城市搜索 + 主城市切换 + 并行拉取）**
- [x] **服务端音乐播放器（媒体上传 + LRC 同步歌词 + 频谱可视化）**
- [x] **服务端上传背景（支持图片 / GIF / 视频，走 media 目录）**
- [x] **多主题首页：樱粉 / Q 版二次元 / 暗夜极简 / 复古纸质**
- [x] **AI 反代（绕过 CORS / 524 / Cloudflare 拦截）**
- [x] **Gemini 原生生图（自动判定 OpenAI vs Google 协议）**
- [x] **生图卡片化（胶囊元数据 + 操作按钮 + 4K 提示）**
- [x] **模型可用性台账（下拉前缀 ✓/❄/⚠/·）**
- [x] **AI 面板可拖动 + 可调大小 + 位置记忆**
- [x] **可编辑站点标题**
- [x] **首次使用空状态引导卡**
- [ ] 从浏览器地址栏拖拽即添加
- [ ] 智能命中排序（按 `clickCount` 自动置顶热门）
- [ ] 聚合仪表盘（天气 + 今日任务 + 一言 + 最近博客）
- [ ] 生图选区局部重绘（借鉴 ChatGpt-Image-Studio 的 inpaint）
- [ ] 多张图同时生成（n=2/3/4，目前 Gemini 是循环调用）

欢迎继续告诉我你想要的，持续迭代 🌸

---

## 👥 多账号隔离（v1.21+）

- **每个账号数据完全隔离**：导航/设置/AI 会话/提醒/日历/媒体/图库均按账号存储（`user_data` 等表 + `user_id` 列）
- **服务端真鉴权**：登录提交 `SHA-256("用户名::密码")`（明文不过线），服务端签发 session token（7 天 / 勾选保持登录 30 天）；登录接口有限速（每 IP 15 分钟 10 次失败）
- **无缝迁移**：首次启动自动把旧单账号数据归属给用户 #1（admin），凭据沿用原账号；迁移前自动备份 `sakura.db.bak-multiuser`
- **账号管理**：不开放注册；管理员在「设置 → 👥 多账号管理」中添加/删除账号、重置密码（删除账号会连带删除其全部数据与媒体文件）
- **兼容性**：`SAKURA_API_KEY` 仍可用于运维脚本（视为用户 #1）；整库导出/导入（zip）收紧为仅管理员
- 媒体/图库文件读取沿用「随机文件名即密钥」策略（`<img>/<audio>` 无法携带请求头），列表/上传/删除严格按账号隔离

## 开源发布与隐私

请阅读 [SECURITY.md](SECURITY.md)。使用 `npm run release:source` 生成允许公开的源码包；该包只包含发布清单中的代码与文档，不包含旧 Git 历史、数据库、`.env`、开发工具记录或本机配置。已有旧凭据的私有 Git 仓库不可直接改为公开。
