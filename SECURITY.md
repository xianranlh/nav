# 凭据与公开源码

账号数据和源码分开保存。发布源码前运行：

```sh
npm test
npm run test:privacy
npm run audit:source
npm run release:source
```

`release:source` 按 `scripts/source-manifest.json` 的文件清单生成 `dist/open-source/nav-source.tar.gz`，不携带 `.git`。清单之外的新增文件不会自动发布；增加代码文件时应先更新清单。校验器只报告文件位置和问题类型，不输出密钥内容。

本机存在数据库和部署配置时，校验器还会将其中的 API Key、登录哈希、会话、SSO 密钥、部署域名与待发布文件比对。可以用 `python3 scripts/audit_source.py --private-values /path/to/private-values.json` 补充私有比对值；文件格式为 `[{"kind":"apiKey","value":"待检查的实际值"}]`，这个文件必须保存在发布目录之外。模式扫描和已知值比对无法证明不存在未知形式的秘密，增加截图、附件和二进制资源时仍要人工检查。

## 各类数据放在哪里

| 内容 | 私有存储 | 是否可公开 |
| --- | --- | --- |
| 用户名、登录凭据哈希 | `users` 表 | 否；哈希可用于登录，泄漏后必须换密码 |
| 登录会话 Token | `sessions` 表，浏览器登录态 | 否 |
| AI API Key | `user_ai_settings`，兼容旧表和业务 bundle | 否；当前按明文配置保存在 SQLite 中 |
| WebDAV 用户名/密码、Gist Token | `user_data.payload.sync` | 否 |
| SSO 签名密钥 | `DATA_DIR/sso.secret` | 否；文件权限为 `0600` |
| 初始管理员密码、运维密钥、私有域名和 Vault 路径 | 私有 `.env` / 运行环境 | 否 |
| 桌面服务地址、本机图标主机映射、同步导出路径 | `desktop/config.local.json`、`scripts/local-site-hosts.json`、`scripts/obs-sync.local.json` | 按部署者意愿公开，默认排除 |
| 导航、笔记、日历、聊天、媒体和备份 | `data/`、Vault、导出 JSON/ZIP | 否 |

SQLite 不会自动加密。拥有数据库或完整备份的人能够读取其中的 API Key、个人内容和会话。`.gitignore` 保护正常提交，`.dockerignore` 保护构建上下文；它们不会清除已经提交的文件或历史。

新安装没有通用默认密码。空库需要 `INITIAL_ADMIN_PASSWORD`（至少 12 位），可通过 `INITIAL_ADMIN_USERNAME` 指定账号。服务器仅将登录凭据哈希写入数据库；初始化后可以从环境中移除初始密码。已有数据库不会因环境变量变化而重置。

SSO 默认使用当前主机 Cookie。跨站部署在私有环境中设置 `SSO_COOKIE_DOMAIN` 和 `SSO_ALLOWED_HOSTS`（逗号分隔）；不在代码中写个人域名。桌面构建通过 `NAV_APP_URL` 或本机配置指定 HTTPS 地址，打包时写入安装包元数据，本机配置文件本身不打包。

## 同步、备份和媒体

- 云端同步默认剥离 AI Key；仅在显式打开对应选项后包含。WebDAV 用户名/密码及 Gist Token 始终剥离。
- 登录凭据哈希始终从云端同步文件排除；原有旧开关不能开启上传。
- 本地 JSON 和完整 SQLite/ZIP 备份用于私有恢复，会包含敏感配置。不要把这些文件作为示例数据上传到公开仓库或 Release。
- 部分背景、音乐和图库使用随机文件名作为公开分享链接；知道完整链接的人可以读取内容。随机链接不等同于登录鉴权。不要将私有媒体地址粘贴进公开文档或截图。

## 已经存在历史记录时

可运行 `npm run audit:history` 检查本地所有引用中的历史对象。检查会报告敏感凭据模式以及非匿名提交邮箱。这个命令不会修改历史，也不会访问远端。

一旦凭据进入历史，应先撤销或更换；删除当前行和追加提交不能撤销旧历史、远端缓存、分叉或已下载的副本。用于开源的稳妥交付是：从校验过的源码包建立全新仓库，再推送到新的公开仓库。不要将已有敏感历史的私有仓库直接改为公开，也不要迁入旧分支或标签。

公开 Git 提交会展示作者名称和邮箱。首次公开提交前设置准备公开的署名和 GitHub 提供的 noreply 邮箱，并检查项目版权与归属信息。
