# Gerrit：把审核提交重新放回暂存区

本流程适用于“提交已经上传到 Gerrit，之后需要修改，或者 abandon 后重新发起审核”。插件可查询项目审核、获取远程分支和指定 Gerrit patch set，不自动修改 Gerrit 服务端状态或上传代码。REST 连接与查询方法见 [团队说明](TEAM.md)。

## 先选择审核方式

| 意图 | Gerrit 上的动作 | 本地提交说明 |
| --- | --- | --- |
| 修改后继续同一条审核 | 审核仍开放则直接继续；已 abandon 则先 Restore Change | 保留原 Change-Id，在相同仓库和目标分支上传为新 patch set |
| 原审核保持 abandon，重新创建另一条审核 | 原审核继续保持 abandon | 移除原 Change-Id / Gerrit Link，由仓库的 commit-msg hook 生成新标识 |

同一个 Change-Id 不等于同一个 Git 提交 hash。修改代码后，Git 提交 hash 会变化；Gerrit 根据审核标识、仓库和目标分支关联审核。若使用同一个标识上传到已 abandon 的审核，Gerrit 会拒绝并提示 change closed；应 Restore 后继续，或换新标识重新开审核。

## 在插件里操作

1. 打开提交图，选择对应的本地提交，先核对变更文件与逐行差异。
2. 点击 **重新编辑此提交**，选择 **继续原审核** 或 **新建 Gerrit 审核**。
3. 选择基线。只是修改原来的代码，选择 **原父提交**；如果错误是依赖了不该带上的提交，选择正确的目标分支。分支使用当前本地引用，如需最新基线先通过“获取团队更新”手动获取。
4. 输入新的工作分支名，核对弹窗后确认。当前修改会先被保存；原分支、原提交和备份引用会保留。
5. 插件打开 **工作区更改**，原提交的改动已经出现在 **已暂存**。编辑代码后，这些新增修改会出现在 **未暂存**，需要再次暂存才能纳入第二次提交。
6. 核对提交说明和 Change-Id，点击 **提交更改**。新提交会以所选基线为父提交。原父提交模式相当于用修改后的 B′ 替换工作分支中的 B。
7. 进入 **提交前检查**，选择正确目标分支，核对独有提交、Change-Id 和基线，避免再次误带提交。继续原审核且审核已 abandon 时，先在 Gerrit 中 Restore Change。然后用你们项目原有的 Gerrit 上传命令上传本地新提交。

例如原分支为 A → B → C，要重做 B：选择 B 并选原父提交 A。新工作分支的 HEAD 停在 A，B 相对 A 的修改放入暂存区；改完再提交得到 A → B′。原分支 A → B → C 保留，C 不会混进这次重提。

如果原来是 A → P → B，P 是不该携带的依赖，单纯把 B 拆回暂存区仍以 P 为基线，不能修正依赖错位。此时应在向导中选择正确的目标分支，只把 B 相对 P 的改动重新应用过去。若 B 的功能实际上依赖 P，则还需要调整代码或协调关联提交，插件不会自动消除逻辑依赖。

## 使用终端的对应做法

以下示例仅适用于选中的是一个普通单父提交。先妥善保存当前未提交修改，再将 B_HASH 替换为实际完整提交编号；分支名称应选择尚未使用的名字。

~~~bash
# 原分支保留，在 B 上创建新的工作分支
git switch -c review/retry B_HASH

# 新分支 HEAD 回到 B 的父提交；B 的文件内容与暂存状态保留
git reset --soft HEAD^

# 编辑代码后，把本次希望提交的文件重新暂存
git add -- path/to/changed-file
git diff --cached

# 打开提交说明编辑器；复制原说明并按审核方式保留或更换审核标识
git commit
~~~

如果只是继续同一条开放审核，也可以在对应提交上修改、暂存后执行 `git commit --amend` 并保留原 Change-Id。插件的重新编辑流程会在单独分支上得到同样基线上的替代提交，同时保留原始分支。

## 标识与 hook 检查

插件会检查继续原审核时是否保留原标识，以及新建审核时是否误用了原标识。新建审核草稿没有标识时，提交前会检查仓库配置下的 commit-msg hook 是否存在；团队 hook 的行为和你实际填写的提交说明仍需核对。请按你们 Gerrit 项目的说明安装 hook。仓库使用 gerrit.reviewUrl 时，官方 hook 可能生成 Gerrit Link trailer，新版 Gerrit 可用它关联审核。

移到新基线时如有冲突，先在编辑器解决并暂存，再提交。原现场和原提交继续保留在恢复记录中；在冲突解决前，插件不会自动切回其他分支。

## 官方参考

- [Gerrit Change-Ids](https://gerrit-review.googlesource.com/Documentation/user-changeid.html)
- [Gerrit change closed](https://gerrit-review.googlesource.com/Documentation/error-change-closed.html)
- [Gerrit commit-msg hook](https://gerrit-review.googlesource.com/Documentation/cmd-hook-commit-msg.html)
- [Git reset](https://git-scm.com/docs/git-reset)
