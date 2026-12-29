import * as vscode from "vscode";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { GitError, GitRepository } from "./git";
import { reviewIds } from "./gerrit";
import { parseReviewRef } from "./team";
import type { DiffRequest, DiffScope, ReviewMode, Snapshot } from "./types";

interface BuiltinRepository { rootUri: vscode.Uri; state: { onDidChange: vscode.Event<void> } }
interface BuiltinGit { repositories: BuiltinRepository[]; onDidOpenRepository: vscode.Event<BuiltinRepository>; onDidCloseRepository: vscode.Event<BuiltinRepository> }
interface Message { requestId: number; command: string; [key: string]: unknown }

function text(value: unknown, name: string, max = 500): string {
  if (typeof value !== "string" || value.length > max || value.includes("\0")) throw new GitError("无效的请求字段：" + name);
  return value;
}
function names(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 3000) throw new GitError("请一次选择 1 至 3000 个文件。");
  return value.map(name => text(name, "文件路径", 4096));
}

class Launcher implements vscode.TreeDataProvider<vscode.TreeItem> {
  getTreeItem(item: vscode.TreeItem): vscode.TreeItem { return item; }
  getChildren(): vscode.TreeItem[] {
    const open = new vscode.TreeItem("打开 Git 提交工作室");
    open.iconPath = new vscode.ThemeIcon("git-merge");
    open.command = { command: "gitWorkspaceStudio.open", title: "打开 Git 提交工作室" };
    open.tooltip = "提交关系图 · 文件差异 · 历史开发 · 工作现场恢复";
    const help = new vscode.TreeItem("从任意提交开始，保存每次工作现场");
    help.iconPath = new vscode.ThemeIcon("history");
    return [open, help];
  }
}

class Studio implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private repositories = new Map<string, GitRepository>();
  private selected?: string;
  private historyRef = "all";
  private comparisonRef = "";
  private limit = this.pageSize();
  private api?: BuiltinGit;
  private refreshing?: ReturnType<typeof setTimeout>;
  private busy = false;
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly log = vscode.window.createOutputChannel("Git Workspace Studio");
  private statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 8);

  constructor(private readonly context: vscode.ExtensionContext) {
    this.statusBar.text = "$(git-merge) Git Studio";
    this.statusBar.tooltip = "打开 Git 提交工作室";
    this.statusBar.command = "gitWorkspaceStudio.open";
    this.statusBar.show();
    this.subscriptions.push(this.log, this.statusBar, vscode.workspace.registerTextDocumentContentProvider("gws-content", {
      provideTextDocumentContent: async uri => {
        const query = new URLSearchParams(uri.query);
        const repository = this.repositories.get(query.get("repo") ?? "");
        if (!repository) throw new GitError("此仓库已关闭，请重新打开 Git 工作室。");
        return repository.fileContent(text(query.get("ref"), "版本"), text(query.get("path"), "路径", 4096));
      },
    }));
  }

  private pageSize(): number {
    const size = vscode.workspace.getConfiguration("gitWorkspaceStudio").get<number>("historyPageSize", 150);
    return Number.isFinite(size) ? Math.max(25, Math.min(1000, Math.floor(size))) : 150;
  }

  async initialize(): Promise<void> {
    if (!vscode.workspace.isTrusted) return;
    try {
      const extension = vscode.extensions.getExtension<{ getAPI(version: number): BuiltinGit }>("vscode.git");
      if (extension) { if (!extension.isActive) await extension.activate(); this.api = extension.exports.getAPI(1); }
      if (this.api) {
        for (const repository of this.api.repositories) this.watch(repository);
        this.subscriptions.push(this.api.onDidOpenRepository(repository => { this.watch(repository); this.scheduleRefresh(); }));
        this.subscriptions.push(this.api.onDidCloseRepository(repository => { this.repositories.delete(repository.rootUri.fsPath); this.scheduleRefresh(); }));
      }
      await this.discover();
    } catch (error) { this.log.appendLine("初始化：" + this.errorText(error)); }
    this.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => this.scheduleRefresh()));
  }

  private watch(repository: BuiltinRepository): void { this.subscriptions.push(repository.state.onDidChange(() => this.scheduleRefresh())); }
  private scheduleRefresh(): void {
    if (this.refreshing) clearTimeout(this.refreshing);
    this.refreshing = setTimeout(() => {
      if (this.busy || !this.panel?.visible) return;
      void this.state().then(value => this.panel?.webview.postMessage({ type: "state", value })).catch(error => this.log.appendLine(this.errorText(error)));
    }, 650);
  }

  private async discover(): Promise<void> {
    const directories = new Set([
      ...(this.api?.repositories ?? []).map(repository => repository.rootUri.fsPath),
      ...(vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === "file").map(folder => folder.uri.fsPath),
    ]);
    await Promise.all([...directories].map(async directory => {
      if (this.repositories.has(directory)) return;
      try { const repository = await GitRepository.open(directory); this.repositories.set(repository.root, repository); }
      catch { /* A workspace folder is not necessarily a Git repository. */ }
    }));
    if (!this.selected || !this.repositories.has(this.selected)) {
      const active = vscode.window.activeTextEditor?.document.uri.fsPath;
      const keys = [...this.repositories.keys()];
      this.selected = keys.find(root => active && this.isInside(root, active)) ?? keys[0];
      this.historyRef = "all"; this.comparisonRef = ""; this.limit = this.pageSize();
    }
  }

  private isInside(root: string, file: string): boolean {
    const relative = path.relative(root, file);
    return !relative || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
  }

  private repository(): GitRepository {
    const repository = this.selected && this.repositories.get(this.selected);
    if (!repository) throw new GitError("请先打开一个 Git 仓库。"); return repository;
  }

  private async state(): Promise<{ repositories: { root: string; name: string }[]; snapshot: Snapshot | null; maxLimit: number }> {
    await this.discover();
    const repository = this.selected ? this.repositories.get(this.selected) : undefined;
    if (repository) {
      const refs = await repository.refs();
      if (this.historyRef !== "all" && this.historyRef !== "HEAD" && !refs.some(ref => ref.fullName === this.historyRef)) this.historyRef = "all";
      if (this.comparisonRef && !refs.some(ref => ref.fullName === this.comparisonRef)) this.comparisonRef = "";
    }
    return { repositories: [...this.repositories.values()].map(repository => ({ root: repository.root, name: path.basename(repository.root) })), snapshot: repository ? await repository.snapshot(this.limit, this.historyRef, this.comparisonRef) : null, maxLimit: 3000 };
  }

  async open(): Promise<void> {
    if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage("请先信任当前工作区，再使用 Git Workspace Studio。"); return; }
    if (this.panel) { this.panel.reveal(); await this.refresh(); return; }
    this.panel = vscode.window.createWebviewPanel("gitWorkspaceStudio", "Git Workspace Studio", vscode.ViewColumn.One, {
      enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "media")],
    });
    this.panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, "media", "activity.svg");
    this.panel.webview.html = this.html(this.panel.webview);
    const messages = this.panel.webview.onDidReceiveMessage(message => { void this.receive(message); });
    this.panel.onDidDispose(() => { messages.dispose(); this.panel = undefined; });
    this.panel.onDidChangeViewState(event => { if (event.webviewPanel.visible) this.scheduleRefresh(); });
  }

  async refresh(): Promise<void> {
    if (!this.panel) return;
    try { await this.panel.webview.postMessage({ type: "state", value: await this.state() }); }
    catch (error) { await this.panel.webview.postMessage({ type: "error", message: this.errorText(error) }); }
  }

  private async receive(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== "object") return;
    const message = raw as Message;
    if (!Number.isSafeInteger(message.requestId) || typeof message.command !== "string") return;
    if (!vscode.workspace.isTrusted) return;
    const mutations = ["continue", "worktree", "restore", "stage", "unstage", "commit", "rework", "fetchTeam", "fetchReview"];
    const mutation = mutations.includes(message.command);
    if (this.busy && (mutation || ["selectRepository", "addRepository", "historyRef", "comparisonRef", "loadMore"].includes(message.command))) { await this.reply(message.requestId, undefined, "另一个操作尚未完成，请稍候。"); return; }
    if (mutation) this.busy = true;
    try {
      const value = await this.dispatch(message);
      await this.reply(message.requestId, value);
      if (mutation) {
        await vscode.commands.executeCommand("git.refresh").then(undefined, () => {});
        await this.refresh();
      }
    } catch (error) {
      this.log.appendLine(new Date().toISOString() + " " + message.command + ": " + this.errorText(error));
      await this.reply(message.requestId, undefined, this.errorText(error));
      if (mutation) await this.refresh();
    } finally { if (mutation) this.busy = false; }
  }

  private async reply(requestId: number, value?: unknown, error?: string): Promise<void> { await this.panel?.webview.postMessage({ type: "response", requestId, value, error }); }
  private errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

  private async dispatch(message: Message): Promise<unknown> {
    switch (message.command) {
      case "bootstrap": case "refresh": return this.state();
      case "selectRepository": {
        const root = text(message.root, "仓库路径", 4096); if (!this.repositories.has(root)) throw new GitError("仓库已关闭，请重新选择。");
        this.selected = root; this.historyRef = "all"; this.comparisonRef = ""; this.limit = this.pageSize(); return this.state();
      }
      case "addRepository": {
        const selection = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: "选择 Git 仓库" });
        if (selection?.[0]) { const repository = await GitRepository.open(selection[0].fsPath); this.repositories.set(repository.root, repository); this.selected = repository.root; this.historyRef = "all"; this.comparisonRef = ""; this.limit = this.pageSize(); }
        return this.state();
      }
      case "historyRef": this.historyRef = text(message.ref, "历史范围", 512); this.limit = this.pageSize(); return this.state();
      case "comparisonRef": {
        const ref = text(message.ref, "对比分支", 512);
        if (ref && !(await this.repository().refs()).some(item => item.fullName === ref)) throw new GitError("对比分支已不存在，请刷新后重选。");
        this.comparisonRef = ref; return this.state();
      }
      case "fetchTeam": return this.fetchTeam();
      case "fetchReview": return this.fetchReview();
      case "loadMore": this.limit = Math.min(3000, this.limit + this.pageSize()); return this.state();
      case "detail": return this.repository().detail(text(message.hash, "提交编号"));
      case "diff": return this.repository().diff(this.diffRequest(message));
      case "nativeDiff": await this.nativeDiff(this.diffRequest(message)); return null;
      case "continue": return this.continueFrom(text(message.hash, "提交编号"), false);
      case "rework": return this.rework(text(message.hash, "提交编号"));
      case "worktree": return this.continueFrom(text(message.hash, "提交编号"), true);
      case "restore": return this.restore(text(message.id, "恢复编号"));
      case "stage": await this.saveEditors(); await this.repository().stage(names(message.paths)); return { message: "已暂存所选文件" };
      case "unstage": await this.repository().unstage(names(message.paths)); return { message: "已取消暂存，文件修改已保留" };
      case "commit": {
        await this.saveEditors();
        const hash = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "正在提交（会执行仓库现有钩子和签名配置）" }, () => this.repository().commit(text(message.message, "提交说明", 20_000)));
        return { message: "提交成功 · " + hash.slice(0, 8), hash, warning: await this.repository().reviewWarning(hash) };
      }
      case "copyHash": await vscode.env.clipboard.writeText(text(message.hash, "提交编号")); return { message: "已复制提交编号" };
      case "showLog": this.log.show(); return null;
      default: throw new GitError("不支持的操作。");
    }
  }

  private diffRequest(message: Message): DiffRequest {
    const scope = text(message.scope, "差异范围");
    if (!["commit", "staged", "working"].includes(scope)) throw new GitError("无效的差异范围。");
    return { scope: scope as DiffScope, path: text(message.path, "文件路径", 4096), hash: message.hash === undefined ? undefined : text(message.hash, "提交编号") };
  }

  private async saveEditors(): Promise<void> {
    const repository = this.repository();
    const dirty = vscode.workspace.textDocuments.filter(document => document.isDirty && document.uri.scheme === "file" && this.isInside(repository.root, document.uri.fsPath));
    for (const document of dirty) if (!await document.save()) throw new GitError("文件尚未保存，操作已取消。");
  }

  private async pickRemote(repository: GitRepository): Promise<string | undefined> {
    const remotes = await repository.remotes();
    if (!remotes.length) throw new GitError("此仓库尚未配置远程。请先通过 Git 配置团队仓库 remote，再获取更新。");
    if (remotes.length === 1) return remotes[0];
    return vscode.window.showQuickPick(remotes, { title: "选择团队仓库远程", placeHolder: "使用此远程已有的 Git 凭据或 SSH 配置", ignoreFocusOut: true });
  }

  private async fetchTeam(): Promise<unknown> {
    const repository = this.repository(); const remote = await this.pickRemote(repository);
    if (!remote) return { cancelled: true };
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "正在从 " + remote + " 获取团队分支更新" }, () => repository.fetchTeam(remote));
    this.historyRef = "all";
    return { message: "已获取 " + remote + " · " + result.changedBranches + " 个远程跟踪分支更新", nextView: "history", state: await this.state() };
  }

  private async fetchReview(): Promise<unknown> {
    const repository = this.repository(); const remote = await this.pickRemote(repository);
    if (!remote) return { cancelled: true };
    const input = await vscode.window.showInputBox({ title: "导入 Gerrit 审核的指定 patch set", prompt: "输入审核编号/patch-set编号（如 12345/2），或 Gerrit Download 中的 refs/changes/45/12345/2。使用已有 Git 认证。", placeHolder: "12345/2", ignoreFocusOut: true,
      validateInput: value => { try { parseReviewRef(value); return undefined; } catch (error) { return this.errorText(error); } },
    });
    if (!input) return { cancelled: true };
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "正在从 " + remote + " 导入 Gerrit patch set" }, () => repository.fetchReview(remote, input));
    this.historyRef = result.ref; this.limit = this.pageSize();
    return { message: "已导入审核 " + result.change + " · patch set " + result.patchSet + "，点选节点可查看变更", selectedHash: result.hash, nextView: "history", state: await this.state() };
  }

  private async continueFrom(hash: string, worktree: boolean): Promise<unknown> {
    const repository = this.repository(); const detail = await repository.detail(hash);
    const branch = await vscode.window.showInputBox({ title: worktree ? "从所选节点创建独立工作树" : "回到所选提交节点并修改 · 输入新分支名", prompt: detail.commit.subject + " · " + hash.slice(0, 8), value: "work/" + hash.slice(0, 8) + "-" + Date.now().toString(36).slice(-4), ignoreFocusOut: true,
      validateInput: async value => { try { await repository.branchAvailable(value); return undefined; } catch (error) { return this.errorText(error); } },
    });
    if (!branch) return { cancelled: true };
    if (worktree) {
      const parent = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, defaultUri: vscode.Uri.file(path.dirname(repository.root)), openLabel: "选择新工作树的父目录" });
      if (!parent?.[0]) return { cancelled: true };
      const folder = path.basename(repository.root) + "-" + branch.replace(/[^a-zA-Z0-9._-]/g, "-");
      const directory = path.join(parent[0].fsPath, folder);
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "正在创建独立 Git 工作树" }, () => repository.createWorktree(hash, branch, directory));
      const choice = await vscode.window.showInformationMessage("已创建新分支和独立工作树：" + directory, "在新窗口打开");
      if (choice) await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(directory), true);
      return { message: "已创建工作树 · " + directory };
    }
    await this.saveEditors();
    const status = await repository.status();
    const action = status.files.length ? "保存现场并创建分支" : "创建并切换分支";
    const transition = "当前工作区将从 " + (status.head?.slice(0, 8) ?? "无提交") + " 切换到所选节点 " + hash.slice(0, 8) + "，代码文件会恢复为该节点的版本，并在新分支 " + branch + " 上继续修改和提交。\n\n";
    const choice = await vscode.window.showWarningMessage("回到提交节点 " + hash.slice(0, 8) + " 并修改？", {
      modal: true, detail: transition + (status.files.length ? "当前已暂存、未暂存和未跟踪文件会保存到 Git stash，并建立恢复记录。被忽略文件不进入备份；遇到覆盖会停止切换。" : "会记录原分支和提交，之后可在恢复记录中返回。"),
    }, action);
    if (choice !== action) return { cancelled: true };
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "保存工作现场并切换历史版本" }, () => repository.continueFrom(hash, branch, true));
    return { message: "工作区已回到节点 " + hash.slice(0, 8) + " · " + branch + "，可以修改并提交" };
  }

  private async restore(id: string): Promise<unknown> {
    const repository = this.repository(); const checkpoint = (await repository.checkpoints()).find(item => item.id === id);
    if (!checkpoint) throw new GitError("恢复记录不存在。");
    const choice = await vscode.window.showWarningMessage("返回 " + (checkpoint.originalBranch ?? checkpoint.originalHead.slice(0, 8)) + " 并恢复当时的修改？", {
      modal: true, detail: "当前修改会先保存成另一条恢复记录。原现场会按暂存与未暂存状态恢复；备份不会自动删除。",
    }, "保存当前现场并返回");
    if (!choice) return { cancelled: true };
    await this.saveEditors();
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "正在恢复原工作现场" }, () => repository.restore(id, true));
    return { message: "已返回原分支并恢复工作现场" };
  }

  private async rework(hash: string): Promise<unknown> {
    const repository = this.repository(); const detail = await repository.detail(hash);
    if (detail.commit.parents.length !== 1 || !detail.files.length) throw new GitError("请选择有文件变更的普通单父提交。首次提交和合并提交仍可通过“回到此节点并修改”打开。");
    const ids = reviewIds(detail.body);
    const modes: (vscode.QuickPickItem & { mode: ReviewMode })[] = [
      { label: "$(git-pull-request-new-changes) 新建 Gerrit 审核", description: "原审核保持 abandon", detail: "移除原 Change-Id / Gerrit Link，让仓库 commit-msg hook 生成新标识。", mode: "new-change" },
      { label: "$(git-pull-request) 继续原审核 · 新 patch set", description: ids[0] ?? "原提交未找到审核标识", detail: "保留原 Change-Id；如果原审核已 abandon，推送前需先在 Gerrit Restore Change。", mode: "same-change" },
    ];
    const mode = await vscode.window.showQuickPick(modes, { title: "重新编辑此提交 · Gerrit 审核方式", placeHolder: "选择重新提交后关联哪条审核", ignoreFocusOut: true });
    if (!mode) return { cancelled: true };
    if (mode.mode === "same-change" && ids.length !== 1) throw new GitError("原提交需要有且只有一个有效 Change-Id / Gerrit Link，才能继续原审核。");
    const parent = detail.commit.parents[0];
    const bases: (vscode.QuickPickItem & { hash?: string; fullName?: string })[] = [
      { label: "$(git-commit) 原父提交", description: parent.slice(0, 12), detail: "把所选提交拆回暂存区，保留原来的依赖基线。", hash: parent },
      ...(await repository.refs()).filter(ref => ref.kind === "branch" || ref.kind === "remote").map(ref => ({ label: (ref.kind === "remote" ? "$(cloud) " : "$(git-branch) ") + ref.name, description: ref.hash.slice(0, 12), detail: "只将所选提交的改动移到此基线，修正依赖错位。使用当前本地引用；可先通过“获取团队更新”更新基线。", fullName: ref.fullName })),
    ];
    const base = await vscode.window.showQuickPick(bases, { title: "重新编辑此提交 · 选择基线", placeHolder: "基线正确选原父提交；依赖错位则选正确的目标分支", ignoreFocusOut: true });
    if (!base) return { cancelled: true };
    const baseHash = base.hash ?? await repository.resolveRef(base.fullName!);
    const branch = await vscode.window.showInputBox({ title: "重新编辑此提交 · 新分支名称", value: "review/" + hash.slice(0, 8) + "-" + Date.now().toString(36).slice(-4), ignoreFocusOut: true,
      validateInput: async value => { try { await repository.branchAvailable(value); return undefined; } catch (error) { return this.errorText(error); } },
    });
    if (!branch) return { cancelled: true };
    await this.saveEditors();
    const choice = await vscode.window.showWarningMessage("把提交 " + hash.slice(0, 8) + " 重新放入暂存区？", { modal: true,
      detail: "会保存当前现场，在新分支 " + branch + " 上操作，原分支和原提交保留。\n\n基线：" + baseHash.slice(0, 12) + (baseHash === parent ? "（原父提交）" : "（重新应用改动；可能需要解决冲突）") + "\n审核方式：" + (mode.mode === "same-change" ? "继续原审核；保留原 Change-Id，abandon 后需手动 Restore Change。" : "新建审核；移除原标识，提交时运行你们仓库的 commit-msg hook。") + "\n\n可修改代码、重新暂存并提交。本操作只处理本地 Git，不操作 Gerrit 服务。",
    }, "保存现场并重新编辑");
    if (!choice) return { cancelled: true };
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "将历史提交变更放回暂存区" }, () => repository.reworkCommit(hash, branch, mode.mode, true, baseHash));
    return { message: "已将所选提交的改动放入暂存区，请修改后重新暂存并提交", nextView: "workspace", state: await this.state() };
  }

  private virtualUri(repository: GitRepository, ref: string, file: string): vscode.Uri {
    return vscode.Uri.from({ scheme: "gws-content", path: "/" + file, query: new URLSearchParams({ repo: repository.root, ref, path: file }).toString() });
  }

  private async nativeDiff(request: DiffRequest): Promise<void> {
    const repository = this.repository(); const descriptor = await repository.diffDescriptor(request);
    const previousPath = descriptor.originalPath ?? request.path;
    let left: vscode.Uri; let right: vscode.Uri;
    if (request.scope === "commit") {
      left = this.virtualUri(repository, descriptor.added || !descriptor.base ? "EMPTY" : descriptor.base, previousPath);
      right = this.virtualUri(repository, descriptor.deleted ? "EMPTY" : request.hash!, request.path);
    } else if (request.scope === "staged") {
      left = this.virtualUri(repository, descriptor.added || !descriptor.base ? "EMPTY" : descriptor.base, previousPath);
      right = this.virtualUri(repository, descriptor.deleted ? "EMPTY" : "INDEX", request.path);
    } else {
      left = this.virtualUri(repository, descriptor.added ? "EMPTY" : "INDEX", previousPath);
      right = descriptor.deleted ? this.virtualUri(repository, "EMPTY", request.path) : vscode.Uri.file(path.join(repository.root, ...request.path.split("/")));
    }
    await vscode.commands.executeCommand("vscode.diff", left, right, path.basename(request.path) + " · " + (request.scope === "commit" ? request.hash!.slice(0, 8) : request.scope === "staged" ? "暂存区" : "工作区"), { preview: true });
  }

  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(24).toString("base64");
    const resource = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "media", name)).toString();
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src ' + webview.cspSource + ' data:; style-src ' + webview.cspSource + '; script-src \'nonce-' + nonce + '\'; font-src ' + webview.cspSource + ';">' +
      '<link rel="stylesheet" href="' + resource("main.css") + '"><title>Git Workspace Studio</title></head><body>' +
      '<div id="app"><div class="boot"><span class="spinner"></span>正在连接本地 Git 仓库…</div></div>' +
      '<script nonce="' + nonce + '" src="' + resource("graph.js") + '"></script><script nonce="' + nonce + '" src="' + resource("main.js") + '"></script></body></html>';
  }

  dispose(): void { if (this.refreshing) clearTimeout(this.refreshing); this.panel?.dispose(); for (const item of this.subscriptions) item.dispose(); }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const studio = new Studio(context);
  context.subscriptions.push(studio, vscode.window.registerTreeDataProvider("gitWorkspaceStudio.launcher", new Launcher()),
    vscode.commands.registerCommand("gitWorkspaceStudio.open", () => studio.open()),
    vscode.commands.registerCommand("gitWorkspaceStudio.refresh", () => studio.refresh()));
  await studio.initialize();
}

export function deactivate(): void { /* Disposables are owned by the extension context. */ }
