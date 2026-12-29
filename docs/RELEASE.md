# Git Workspace Studio 0.4.0

独立 VS Code / Cursor 扩展，公开源码，MIT 许可，与 Daily 工作台分开。

- 可视化浏览本地和团队 Git 提交，查看每次修改的文件与逐行差异。
- 在历史节点继续开发，或把单次提交改动放回暂存区重新编辑；保存原提交、原工作现场与恢复记录。
- 新增 Gerrit 项目审核查询、状态/评分摘要、patch set 导入和两个版本比较。
- 新增任意节点对比及只读提交前检查，核对基线、依赖提交和 Change-Id。
- 修正 Windows 大量文件暂存、首次提交前取消暂存、异步状态和操作成功后误报等问题。

从本 Release 下载 VSIX，在扩展页选择“从 VSIX 安装”；SHA-256 文件用于校验下载内容。需要 Git 2.40+ 与 VS Code 1.95+ 或兼容的 Cursor。

Gerrit REST 采用 HTTPS 匿名或 Basic HTTP 认证，代码导入使用现有 Git remote。不会自动推送、修改审核状态或写入评分。patch set 比较包含基线变化。团队真实服务器的认证和权限需在实际环境中验证。

验证方式与已知边界见仓库的 docs/QUALITY.md、docs/GERRIT.md、docs/TEAM.md。
