# 隐私与本地数据

Git Workspace Studio 不包含遥测、广告、第三方分析脚本或自动上传代码的服务。扩展代码和依赖可在本仓库审查；VS Code 自身的数据政策由编辑器提供方负责。

## 数据保存在哪里

| 数据 | 位置与用途 |
| --- | --- |
| 提交草稿、手动已查看标记、入门提示偏好 | VS Code 当前工作区的扩展存储；重开和重启时恢复。不是 SecretStorage，请不要在提交说明里填写凭据 |
| Gerrit 地址、项目、HTTP 用户名 | 当前工作区存储，用于用户主动发起的项目查询；诊断摘要不显示这些值 |
| Gerrit HTTP 密码 | VS Code SecretStorage；断开该仓库连接时删除对应密码 |
| 原分支/提交位置、stash 与恢复元数据 | Git common directory 下的恢复 JSON 和自定义引用；stash 可能包含未提交代码，按 Git 仓库资料保护 |
| 输出日志 | 当前编辑器的 Git Workspace Studio 输出通道，用于定位错误；错误内容可能包含本地路径，分享前需自行检查 |

工作区存储按扩展 ID 和 VS Code 工作区隔离，不启用 Settings Sync。远程窗口的数据保存在对应远端环境。同一仓库以另一工作区、单独 worktree 窗口或不同 Publisher ID 打开时，不保证共享草稿和查看进度。

## 网络访问

只在用户主动选择获取团队更新、导入审核或查询 Gerrit 时联系所选 Git remote 或配置的 Gerrit 服务器。Git 使用机器上已有的认证；REST 使用 HTTPS 匿名或 HTTP Basic 认证。扩展不自动轮询、推送或更改 Gerrit 审核状态。打开 Gerrit 链接会交给编辑器/系统浏览器。

Git 提交会运行仓库已有的 hooks 与签名配置；这些外部程序有自己的行为，扩展不替代团队对仓库和 hook 的信任判断。

## 保留与清理

界面数据最多约 2 MiB，保留最近 100 份草稿、200 组查看上下文，每组最多 3000 个文件；超限清理较旧条目并提示，不截断保留的草稿。单份草稿最多 20000 字符。查看进度可在相应提交/比较内重置，草稿可在提交说明框清空。界面底部显示保存回执；写入失败时当前页面保留内容并提供重试。

Git 现场备份不会因清空草稿、重置标记、关闭面板或卸载扩展而自动删除。卸载扩展也不承诺清除 VS Code 已保存的扩展状态。删除仓库备份前应先核对恢复 JSON、引用和 stash；不要用删除备份的方式解除操作锁。

反馈可在 [GitHub Issues](https://github.com/niangui1/git-workspace-studio/issues) 提交。诊断复制摘要会隐藏路径、姓名、邮箱、服务器地址和凭据，但手动附加的代码、截图或日志仍需发送者检查。

English: The extension has no telemetry or automatic code upload. Drafts and review markers stay in VS Code workspace storage; Gerrit passwords use SecretStorage. Network requests occur only when the user explicitly fetches Git data or queries configured Gerrit servers. Local Git recovery backups are retained independently.
