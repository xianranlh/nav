# Obsidian 同步接入

使用 `scripts/obs-sync-export.py` 从同步服务只读导出 Markdown 和附件，再将输出 Vault 只读挂载到 nav。

- 通过 `NAV_OBS_EXPORT_DIR` 指定本机导出基目录，通过 `OBS_SYNC_STORAGE` 指定同步服务的 storage 目录。
- 在私有 `.env` 中设置 `OBSIDIAN_ENABLED`、`OBSIDIAN_VAULT_HOST_PATH`、`OBSIDIAN_SINGLE_USER_ID` 等部署参数；示例见 `.env.example`。
- 多用户按 `user-<id>` 分目录，单用户挂载指定 Vault。保持源库只读，并在启用定时任务前验证新增、修改、重命名和删除行为。
- 源库、导出 Vault、状态文件、运行日志和备份都属于私有数据，不随源码发布。

具体主机路径、用户与 Vault 的实际映射、cron 内容和回滚位置由部署者自行保存。
