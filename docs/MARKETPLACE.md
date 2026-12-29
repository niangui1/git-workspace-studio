# 扩展市场上架

当前公开分发渠道为 [GitHub Releases](https://github.com/niangui1/git-workspace-studio/releases)。图标、截图、使用引导、隐私说明、反馈模板和兼容测试已进入仓库；Marketplace 发布仍需确认真正拥有权限的 Publisher ID。

## 绑定发布身份

1. 在 [Visual Studio Marketplace 发布者管理页](https://marketplace.visualstudio.com/manage) 登录并创建或选择自己的 Publisher。
2. 将 package.json 的 publisher 从临时标识 **local-workbench** 改为该 Publisher 的 ID。display name 不是 ID；不要使用无权限的标识。
3. 重新执行完整验证和打包，检查 VSIX 的扩展 ID 与发布账号一致。测试从 manifest 动态读取 ID。

已有 local-workbench 版本与正式 Publisher 版本属于不同扩展 ID，VS Code 不会将二者当作同一扩展升级。正式安装前停用临时版本，避免两个实例同时操作仓库。工作区界面数据按扩展 ID 隔离；Git 原提交、stash 和恢复引用仍在仓库中。

## 发布前验证

使用 Node.js 22+：

~~~powershell
npm ci
npm run check
npm test
npm run test:ui
$env:VSCODE_VERSION = "1.95.0"
npm run test:host
$env:VSCODE_VERSION = "stable"
npm run test:host
Remove-Item Env:VSCODE_VERSION
npm audit
npm run package
~~~

CI 包含 Windows、macOS Intel、Linux、Chromium 及两个真实 VS Code 宿主。发布标签与 manifest 必须匹配，全部门禁通过才生成 Release。人工核对 [团队试用清单](PREVIEW.md)，真实 Gerrit 认证和权限需要在团队环境完成。

商店资产：media/icon.png（256×256）、README.md、CHANGELOG.md、LICENSE、docs/images/，以及 [隐私说明](PRIVACY.md)。截图都是示例数据，可运行 npm run screenshots 重新生成。首次发布时将隐私说明的仓库地址填入商店对应字段；填写支持地址和准确的功能边界。

## 上传商店

可以在管理页上传验证后的 VSIX。使用 CLI 时，按 [官方发布文档](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) 为拥有权限的发布者配置发布凭据，再执行：

~~~powershell
npx vsce login YOUR_PUBLISHER_ID
npx vsce publish --packagePath release/git-workspace-studio-0.6.0.vsix
~~~

文件必须是在修改 Publisher 后重新验证生成的包。发布凭据只在本机登录或 CI secret 中配置，不写入仓库、命令行明文示例或聊天。发布后检查扩展详情页、图标/截图、安装 ID、首次引导和版本更新。

## 预发布与正式版

当前团队试用使用经过 CI 的 GitHub VSIX，不要求 Marketplace 账号。若以后使用 Marketplace 的 pre-release 通道，先规划数字版本号：例如 0.7.x 预发布、0.8.x 正式版，避免把同一版本同时用于两个通道。上架前按官方文档确认当前规则，再使用 vsce 的 --pre-release 参数。

GitHub Release 发布不等于 Marketplace 上架，CI 目前没有配置 Marketplace 发布凭据，也不会自动上传商店。
