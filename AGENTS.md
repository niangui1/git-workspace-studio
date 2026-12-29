# Git Workspace Studio

这是独立 VS Code 扩展项目。不要修改相邻的 Daily 项目来完成本项目的任务。

- Git 进程使用参数数组和 shell: false；不可拼接 shell 命令。
- 历史开发通过新分支或 worktree 完成；不得引入自动 hard reset、clean 或强制覆盖。
- 恢复流程必须保留原有提交、Git stash 和恢复元数据；应用失败时不得盲目重复应用。
- 修改 Git 操作后运行 npm test；交付前运行 npm run check 和 npm run package。
- 测试必须使用临时仓库，不得在用户仓库创建测试提交、stash 或分支。
