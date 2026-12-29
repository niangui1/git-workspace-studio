# Git Workspace Studio

独立的 VS Code / Cursor 扩展：查看 Git 提交关系图、文件差异，在历史提交上新建分支或独立工作树继续开发，并保存和恢复原来的工作现场。

这是一个独立项目，与 Daily 工作台没有运行、源码或依赖关系。扩展直接调用编辑器所在机器的 Git；在 Remote SSH / WSL 中则运行在对应远端环境。

## 安装与打开

需要 Git 2.40+ 和 VS Code 1.95+，或支持相同扩展 API 的 Cursor。请将仓库作为受信任的本地文件夹打开。

从 [GitHub Releases](https://github.com/niangui1/git-workspace-studio/releases) 下载对应版本的 VSIX 安装包；同一版本提供 SHA-256 校验文件。源码本地打包的安装包保存在 release/ 目录。

1. 在编辑器的扩展页点击右上角 `…`，选择 **从 VSIX 安装…**。
2. 选择下载的 `git-workspace-studio-0.4.0.vsix`。
3. 打开任意 Git 仓库，点击左侧 Git Workspace Studio 图标，再点击 **打开 Git 提交工作室**。也可使用底部 **Git Studio**，或命令面板中的 **Git Workspace Studio: 打开提交工作室**。

安装到 VS Code 也可以运行：

~~~powershell
code --install-extension ./git-workspace-studio-0.4.0.vsix
~~~

Cursor 使用其扩展页的“从 VSIX 安装”。本项目不上传到扩展市场，不要求登录。

## 主要工作流

**浏览历史**：选择仓库和分支范围。提交关系图保留父子和合并关系；可搜索已加载提交的标题、作者、编号和分支标签。每次默认加载 150 条，可继续加载到 3000 条。点选图上的任一提交节点，即可查看这次提交的全部修改文件、每个文件和整次提交的新增/删除行数。再点文件即可查看逐行增删，或打开编辑器原生左右对比。普通提交对比上一提交；合并提交显示相对第一父提交的差异。

**看团队提交**：点击“获取团队更新”，选择仓库已有的 remote（只有一个时直接使用）。扩展获取该远程的分支到远程跟踪引用，切到全部历史范围，并显示本插件上次成功获取的时间；“本地刷新”只重读本地 Git。可按作者筛选已加载提交。选中团队目标分支（如 origin/main）后，显示当前分支与目标各自独有的提交数，点击计数可筛选，节点也有差异标记。默认跟随当前分支配置的 upstream；没有上游时请手动选择目标。

**看 Gerrit 团队审核**：进入“Gerrit 审核”，为当前本地仓库配置服务器 HTTPS 地址和 Gerrit 项目名。公开项目可匿名读取；私有项目使用 Gerrit HTTP 用户名与 HTTP 密码，密码存入编辑器 SecretStorage。支持查询团队待审、我的提交、待我审核、已 Abandon、已合入，也可填写 Gerrit 查询条件。列表显示状态、作者、分支、评分摘要和可读取的 patch sets，按需分页，每次点击查询读取服务器当前状态。

**导入和比较审核版本**：在审核卡片选择 patch set 后导入，通过仓库已有 remote 和 Git 认证获取代码；插件核对 REST 返回的提交 hash，避免选错项目。也可直接选择两个 patch sets 比较。未配置 REST 时，顶部“导入 Gerrit 审核”仍接受完整引用（如 refs/changes/45/12345/2）或简写 12345/2。引用保存在 refs/git-workspace-reviews/<remote>/<审核编号>/<patch set>，与现场备份分开。

**比较任意两个节点**：在一个提交详情中点击“设为对比起点”，再选择另一个节点点击“比较这两个节点”。可查看文件、增删行数、逐行差异和编辑器原生对比，也可交换方向。比较结果是两个节点的最终文件树差异；patch set 基线发生变化时，基线变化也会包含在内。

**根据图形回到某个节点修改**：点选图上的目标提交，右侧会显示“当前工作区 → 所选节点”的编号。点击“回到此节点并修改”，输入新分支名，并在编辑器弹窗确认。扩展会先保存仓库内打开的文件，记录原来的分支和 HEAD，有修改时用 Git stash 保存已暂存、未暂存和未跟踪文件，再创建并切换到新分支。当前代码目录实际恢复到该节点的版本，新提交会从这个节点接着生长，原分支的后续提交仍然保留。可以在“工作区更改”暂存文件、填写说明并提交；也可以继续使用编辑器原有的源代码管理。

**在独立目录开发**：点击“独立工作树”，输入新分支并选择父目录。扩展使用 Git worktree 从所选提交建立新目录，可以在新窗口打开。这条路径不切换当前目录，也不保存、移动当前目录的修改。

**回到原来的工作现场**：进入“恢复记录”，点击“返回原工作现场”。当前修改会先留下另一条现场备份，然后返回记录中的分支或 detached HEAD，并用 stash 的 `--index` 恢复当时的暂存与未暂存状态。恢复成功后备份仍保留；新分支和新提交也仍然存在。

**Gerrit 修改后重新提交**：点选对应提交，点击“重新编辑此提交”。先选择继续原审核还是新建审核，再选原父提交或正确的基线分支。扩展在新分支上把这一次提交的改动放回暂存区，并载入原提交说明；新建审核会从草稿末尾移除原 Change-Id / Gerrit Link。修改文件后再次暂存并提交即可得到替换后的本地提交。继续原审核时，若 Gerrit 上已 abandon，需先在 Gerrit Restore Change 再上传；新建审核则应使用新的审核标识。完整示例见 [Gerrit 使用说明](docs/GERRIT.md)。

**提交**：工作区更改分为未暂存和已暂存。可逐个或全部暂存、取消暂存；提交仅包含已暂存内容。提交说明支持多行，`Ctrl/⌘ + Enter` 提交。提交执行仓库原有 Git hooks 和签名配置，用户身份沿用本机 Git 配置。首次提交也受支持。

**上传前核对依赖**：进入“提交前检查”，选 Gerrit 目标分支并检查。插件列出当前 HEAD 相对目标分支的独有提交，标记缺失或多个审核标识、多个提交复用同一标识、合并提交、目标分支独有提交，以及没有可见共同祖先的情况。检查只读，不上传代码、不改写历史，也不代表 Gerrit 接受保证。超过 200 个独有提交时只检查最近 200 个，并明确提示不完整。

## 现场保护的范围

- 团队获取和审核导入只写入远程跟踪/审核引用与获取记录，不合并、不切换当前分支，也不改暂存区或工作区。使用显式目标 refspec 和空 refmap，防止仓库自定义 remote.fetch 将更新映射到本地分支。手动获取不 prune、不获取标签、不改 FETCH_HEAD、不递归获取子模块。
- 不执行 hard reset、强制 checkout、清理文件、改写已有提交或自动推送。
- “重新编辑此提交”只移动新建分支：默认在新分支上 soft reset 到所选提交的父提交，代码与暂存区保留；原分支保留。选择其他基线则只将该提交的补丁以三方方式应用到新分支，冲突留在当前工作区供处理。
- 被 Git 忽略的文件不进入 stash。切换使用 `--no-overwrite-ignore`，遇到覆盖风险时 Git 会拒绝操作。
- 有未解决冲突、merge / rebase / cherry-pick / revert / bisect 操作，或子模块修改时，停止当前目录的历史切换。子模块需先在子模块内保存并提交。
- 原分支在其他窗口被移动或删除后，自动返回会停止；可根据恢复记录中的原始提交和 stash 手动恢复到新分支。
- stash 应用发生冲突时保留当前文件和原始备份，标记恢复记录并停止自动重试。请先用编辑器处理冲突。恢复曾中断的记录同样不会自动重复应用。
- 同一仓库的扩展写操作用锁文件互斥。编辑器之外的 Git 操作仍可能并发，因此切换前会再检查工作区状态；请勿在其他工具同时切换分支。
- 扩展只在受信任的文件工作区运行。Webview 使用内容安全策略，本地 Git 参数通过进程参数数组传递，提交说明通过 stdin 传入。

## 备份在哪里

每个现场记录保存到 Git common directory 下的 `git-workspace-studio/<工作树标识>.json`。普通仓库通常位于 `.git/git-workspace-studio/`；linked worktree 使用共同 Git 目录，但各自的恢复记录文件独立。

同时保留 Git 引用：

~~~text
refs/git-workspace-studio/<记录 ID>/head
refs/git-workspace-studio/<记录 ID>/stash    # 有未提交修改时
refs/git-workspace-studio/<记录 ID>/source   # 重新编辑的原提交
~~~

这些引用让备份独立于 stash 列表里的位置，也不依赖扩展的界面缓存。扩展不会自动删除 stash 和备份引用，也不会清理恢复记录。记录中提供手动创建恢复分支和应用 stash 的命令。备份只在本地，正常 clone / fetch 不会传送这些自定义引用；换机需另行备份整个仓库。

若编辑器进程崩溃留下 `operation.lock`，新写操作会报出它的完整路径。确认该仓库没有仍在运行的扩展或 Git 操作后，可手动移除此单个锁文件。不要删除恢复 JSON 或备份引用来解除锁。

## 开发与打包

~~~powershell
npm ci
npm run check
npm test
npm run test:ui
npm run test:host
npm run package
~~~

在 VS Code 打开此项目并按 F5，可启动扩展开发窗口。编译后的宿主代码在 `dist/`，Webview 源码在 `media/`，Git 操作和恢复流程在 `src/git.ts`。扩展没有运行时 npm 依赖。

UI 测试在 Windows 默认使用 Edge，其他平台使用 Playwright Chromium（先运行 `npx playwright install chromium`），可用 `PLAYWRIGHT_CHANNEL` 覆盖。宿主测试使用隔离配置启动本机 VS Code，可用 `VSCODE_EXECUTABLE` 指定安装路径，不修改日常编辑器配置。GitHub Actions 在 Windows / macOS / Linux 运行 Git 测试，并在 Chromium 中验证界面；标签与版本号一致且全部检查通过后，自动打包并发布 VSIX 与校验文件。

测试在系统临时目录创建独立仓库，配置隔离的提交身份与空 hooks，验证实际 Git 的首次提交、合并、重命名、worktree、混合暂存状态、现场往返、备份引用、忽略文件覆盖保护、冲突阻止与锁文件。团队测试使用本地 bare remote 和两份工作副本，验证同事推送、分支差异、自定义 refspec 隔离、Gerrit 引用导入与工作现场保持。它不会操作你当前项目的分支或文件，也不会访问真实团队服务器。

## 当前边界

远程更新和 REST 查询为按需手动执行，不提供自动轮询、pull / push、评论或评分写入、Restore / Abandon 操作。Git 认证和 Gerrit REST HTTP 认证分别配置。REST 支持 HTTPS 下的匿名或 Basic HTTP 认证，不自动跟随 SSO 登录页重定向；企业自签证书需在编辑器运行环境中配置受信任证书。无真实服务器配置时，协议通过本地模拟 Gerrit 验证，仍需在团队服务器验证实际认证与权限。

Gerrit 审核方式由用户选择，扩展不会根据本地 Change-Id 猜测服务端状态。分支独有计数是提交拓扑差异，不代表“未上传”：提交可能已经上传 Gerrit、但尚未合入目标分支。计数覆盖完整可达历史；每侧节点标记最多保留 3000 条。作者筛选和搜索仅作用于已加载的历史，作者以 Git 提交中的名称分组，不验证团队身份。浅克隆只能分析本地已有历史。更多协作说明见 [团队说明](docs/TEAM.md)，验证范围见 [质量记录](docs/QUALITY.md)。

“重新编辑此提交”仅支持有文件变更的单父提交；首次提交和合并提交仍可在节点版本上继续开发。基线分支使用现有本地引用，如需最新远端基线，请先点击“获取团队更新”。多父提交的差异以第一父提交为基准。大于 4 MB 的文本文件不在预览中读取；差异预览最多显示 2200 行，可以使用编辑器原生比较或 Git 工具进一步查看。原生差异编辑器以 UTF-8 解码 Git 文本文件。

官方接口参考：[VS Code Webview](https://code.visualstudio.com/api/extension-guides/webview)、[Workspace Trust](https://code.visualstudio.com/api/extension-guides/workspace-trust)、[Git switch](https://git-scm.com/docs/git-switch)、[Git stash](https://git-scm.com/docs/git-stash)、[Git worktree](https://git-scm.com/docs/git-worktree)。
