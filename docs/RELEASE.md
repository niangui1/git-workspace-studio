# Git Workspace Studio 0.6.0

独立 VS Code / Cursor 扩展，公开源码，MIT 许可，与 Daily 工作台分开。

这是面向扩展市场准备的 GitHub VSIX 版本；Marketplace 正式上架仍需真实 Publisher 账号归属配置。

- 草稿和“已查看”进度保存在 VS Code 工作区，同一工作区关闭重开、重启后可恢复。首次迁移仍可读取的旧页面数据；保存失败保留当前页面内容，可单独重试。
- 新增首次使用引导与环境诊断，复制摘要时隐藏仓库路径、身份、服务器地址和凭据。
- 改善大字号、深浅色与高对比度主题、窄窗口与键盘焦点；提交图支持方向键、Home / End。
- 发布门禁加入 VS Code 1.95.0 与 stable 的真实宿主验证，保留 Windows / macOS Intel / Linux Git 测试与 Chromium 界面测试。
- 补齐商店图标、示例截图、隐私说明、团队试用与上架文档；更新打包依赖并修复审计告警，扩展没有运行时 npm 依赖。
- 保留提交关系图、逐文件差异、文件历史、历史节点开发、工作树总览、单次提交回到暂存区重新编辑、原提交和现场恢复、团队获取、Gerrit 查询与 patch set 比较、提交前检查。

从本 Release 下载 VSIX，在扩展页选择“从 VSIX 安装”；SHA-256 文件用于校验下载内容。需要 Git 2.40+ 与 VS Code 1.95+ 或兼容的 Cursor。

界面数据最多保留 100 份草稿、200 组查看上下文，每组最多 3000 个文件，总计约 2 MiB；达到上限会清理旧条目并提示。不同工作区或远端环境使用独立存储，恢复以保存成功的数据为准。“已查看”不表示 Gerrit 审核通过。工作树总览最多显示 50 个目录。

Gerrit REST 采用 HTTPS 匿名或 Basic HTTP 认证，代码导入使用现有 Git remote。不会自动推送、修改审核状态或写入评分。patch set 比较包含基线变化。团队真实服务器的认证和权限需在实际环境中验证。

结果核对依赖当前扩展宿主内存中的操作回执；宿主重启后，请先核对实际 Git 状态及持久化恢复记录。

Cursor、Remote SSH / WSL 未单独进行桌面实机验证。界面数据与 Git 现场备份是两套独立存储。

验证方式见 docs/QUALITY.md，上架步骤见 docs/MARKETPLACE.md，团队试用见 docs/PREVIEW.md，数据处理见 docs/PRIVACY.md。
