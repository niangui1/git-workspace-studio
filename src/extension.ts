import * as vscode from "vscode";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { GitError, GitRepository, runGit, validatePath } from "./git";
import { WorkspacePreferences } from "./preferences";
import { reviewIds } from "./gerrit";
import { parseReviewRef } from "./team";
import { GerritClient, normalizeGerritUrl } from "./gerrit-client";
import type { GerritConnection } from "./gerrit-client";
import type { DiffRequest, DiffScope, ReviewMode } from "./types";

interface BuiltinRepository { rootUri: vscode.Uri; state: { onDidChange: vscode.Event<void> } }
interface BuiltinGit { repositories: BuiltinRepository[]; onDidOpenRepository: vscode.Event<BuiltinRepository>; onDidCloseRepository: vscode.Event<BuiltinRepository> }
interface Message { requestId: number; clientId: string; command: string; [key: string]: unknown }
interface Operation { requestId: number; clientId: string; command: string; startedAt: string }
interface Response { type: "response"; requestId: number; clientId: string; value?: unknown; error?: string }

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
    const help = new vscode.TreeItem("首次使用引导");
    help.iconPath = new vscode.ThemeIcon("history");
    help.command = { command: "gitWorkspaceStudio.guide", title: "首次使用引导" };
    const diagnostics = new vscode.TreeItem("环境诊断与反馈");
    diagnostics.iconPath = new vscode.ThemeIcon("pulse");
    diagnostics.command = { command: "gitWorkspaceStudio.diagnostics", title: "环境诊断与反馈" };
    return [open, help, diagnostics];
  }
}

export class Studio implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private clientId?: string;
  private repositories = new Map<string, GitRepository>();
  private selected?: string;
  private historyRef = "all";
  private comparisonRef = "";
  private limit = this.pageSize();
  private api?: BuiltinGit;
  private refreshing?: ReturnType<typeof setTimeout>;
  private busy = false;
  private operation?: Operation;
  private lastOperation?: Response;
  private fileRequest?: { id: string; root: string; path: string; ref: string };
  private stateRevision = 0;
  private readonly preferences: WorkspacePreferences;
  private preferenceSequence = 0;
  private viewRequest?: { id: string; view: string };
  private virtualRevision = 0;
  private readonly directoryRoots = new Map<string, string>();
  private readonly watches = new Map<string, vscode.Disposable>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly log = vscode.window.createOutputChannel("Git Workspace Studio");
  private statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 8);

  constructor(private readonly context: vscode.ExtensionContext) {
    this.preferences = new WorkspacePreferences(context.workspaceState);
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
        this.subscriptions.push(this.api.onDidCloseRepository(repository => {
          const key = this.directoryKey(repository.rootUri.fsPath); const root = this.directoryRoots.get(key);
          if (root) this.repositories.delete(root);
          this.directoryRoots.delete(key); this.watches.get(key)?.dispose(); this.watches.delete(key); this.scheduleRefresh();
        }));
      }
      await this.discover();
    } catch (error) { this.log.appendLine("初始化：" + this.errorText(error)); }
    this.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => this.scheduleRefresh()));
  }

  private directoryKey(directory: string): string { const key = path.resolve(directory); return process.platform === "win32" ? key.toLowerCase() : key; }
  private watch(repository: BuiltinRepository): void {
    const key = this.directoryKey(repository.rootUri.fsPath);
    if (!this.watches.has(key)) this.watches.set(key, repository.state.onDidChange(() => this.scheduleRefresh()));
  }
  private scheduleRefresh(): void {
    if (this.refreshing) clearTimeout(this.refreshing);
    this.refreshing = setTimeout(() => {
      if (this.busy || !this.panel?.visible) return;
      void this.refresh();
    }, 650);
  }

  private async discover(): Promise<void> {
    const directories = new Set([
      ...(this.api?.repositories ?? []).map(repository => repository.rootUri.fsPath),
      ...(vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === "file").map(folder => folder.uri.fsPath),
    ]);
    await Promise.all([...directories].map(async directory => {
      const key = this.directoryKey(directory); const known = this.directoryRoots.get(key);
      if (known && this.repositories.has(known)) return;
      try { const repository = await GitRepository.open(directory); this.repositories.set(repository.root, repository); this.directoryRoots.set(key, repository.root); }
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

  private async state() {
    const revision = ++this.stateRevision;
    await this.discover();
    const repository = this.selected ? this.repositories.get(this.selected) : undefined;
    let historyRef = this.historyRef, comparisonRef = this.comparisonRef; const limit = this.limit;
    if (repository) {
      const refs = await repository.refs();
      if (historyRef !== "all" && historyRef !== "HEAD" && !refs.some(ref => ref.fullName === historyRef)) historyRef = "all";
      if (comparisonRef && !refs.some(ref => ref.fullName === comparisonRef)) comparisonRef = "";
    }
    const snapshot = repository ? await repository.snapshot(limit, historyRef, comparisonRef) : null;
    return { revision, repositories: [...this.repositories.values()].map(repository => ({ root: repository.root, name: path.basename(repository.root) })), snapshot, maxLimit: 3000, version: this.context.extension.packageJSON.version as string, gerrit: repository ? this.connection(repository) : null, fileRequest: this.fileRequest?.root === repository?.root ? this.fileRequest : undefined, viewRequest: this.viewRequest };
  }

  async showGuide(): Promise<void> {
    await vscode.commands.executeCommand("workbench.action.openWalkthrough", this.context.extension.id + "#gitWorkspaceStudio.start", false);
  }

  async showDiagnostics(): Promise<void> {
    this.viewRequest = { id: randomBytes(12).toString("hex"), view: "diagnostics" };
    await this.open();
  }

  async showFileHistory(uri?: vscode.Uri): Promise<void> {
    if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage("请先信任当前工作区，再查看文件历史。"); return; }
    if (this.busy) { void vscode.window.showWarningMessage("另一个操作尚未完成，请完成后再打开文件历史。"); return; }
    const target = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (!target || target.scheme !== "file") { void vscode.window.showWarningMessage("请先打开一个本地仓库文件，或在资源管理器中右键文件。"); return; }
    try {
      const stat = await fs.stat(target.fsPath).catch(() => undefined);
      if (stat?.isDirectory()) throw new GitError("请选择文件查看历史。");
      const directory = await fs.realpath(path.dirname(target.fsPath));
      const repository = await GitRepository.open(directory);
      const file = path.relative(repository.root, path.join(directory, path.basename(target.fsPath))).split(path.sep).join("/"); validatePath(file);
      if (this.busy) throw new GitError("另一个操作已开始，请完成后再打开文件历史。");
      this.repositories.set(repository.root, repository); this.selected = repository.root;
      this.historyRef = "all"; this.comparisonRef = ""; this.limit = this.pageSize();
      this.fileRequest = { id: randomBytes(12).toString("hex"), root: repository.root, path: file, ref: "HEAD" };
      await this.open();
    } catch (error) { void vscode.window.showWarningMessage(this.errorText(error)); }
  }

  async open(): Promise<void> {
    if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage("请先信任当前工作区，再使用 Git Workspace Studio。"); return; }
    if (this.panel) { this.panel.reveal(); await this.refresh(); return; }
    const panel = vscode.window.createWebviewPanel("gitWorkspaceStudio", "Git Workspace Studio", vscode.ViewColumn.One, {
      enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "media")],
    });
    this.panel = panel; this.clientId = undefined;
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, "media", "activity.svg");
    panel.webview.html = this.html(panel.webview);
    const messages = panel.webview.onDidReceiveMessage(message => { void this.receive(message, panel); });
    panel.onDidDispose(() => { messages.dispose(); if (this.panel === panel) { this.panel = undefined; this.clientId = undefined; } });
    panel.onDidChangeViewState(event => { if (event.webviewPanel.visible) this.scheduleRefresh(); });
  }

  async refresh(): Promise<void> {
    const panel = this.panel, clientId = this.clientId;
    if (!panel || !clientId) return;
    if (this.busy) { this.scheduleRefresh(); return; }
    try { await this.post(panel, clientId, { type: "state", value: await this.state() }); }
    catch (error) { await this.post(panel, clientId, { type: "error", message: this.errorText(error) }); }
  }

  private async receive(raw: unknown, panel: vscode.WebviewPanel): Promise<void> {
    if (this.panel !== panel) return;
    if (!raw || typeof raw !== "object") return;
    const message = raw as Message;
    if (!Number.isSafeInteger(message.requestId) || message.requestId < 1 || typeof message.command !== "string" || typeof message.clientId !== "string" || !/^[a-zA-Z0-9-]{8,128}$/.test(message.clientId)) return;
    if (message.command === "bootstrap" && message.clientId !== this.clientId) { this.clientId = message.clientId; this.preferenceSequence = 0; }
    if (message.clientId !== this.clientId) return;
    if (!vscode.workspace.isTrusted) { await this.reply(panel, message, undefined, "当前工作区尚未受信任，请信任后重新打开提交工作室。"); return; }
    if (message.command === "savePreferences") {
      try {
        if (!Number.isSafeInteger(message.sequence) || (message.sequence as number) < 1) throw new GitError("无效的保存序号。");
        if ((message.sequence as number) <= this.preferenceSequence) { await this.reply(panel, message, { stale: true }); return; }
        this.preferenceSequence = message.sequence as number;
        const result = await this.preferences.save(message.value);
        await this.reply(panel, message, result);
      } catch { await this.reply(panel, message, undefined, "无法保存草稿和查看进度，请检查编辑器存储空间后重试。"); }
      return;
    }
    if (message.command === "bootstrap" || message.command === "sync") {
      try {
        const preferences = await this.preferences.read();
        let state, warning: string | undefined;
        if (!this.busy) {
          try { state = await this.state(); }
          catch (error) { warning = "操作结果已找回，但本地状态刷新失败：" + this.errorText(error) + "。请刷新并核对实际状态，无需重复操作。"; }
        }
        const receipt = this.lastOperation?.clientId === message.clientId && this.lastOperation.requestId === message.waitingFor ? this.lastOperation : undefined;
        if (warning && !receipt && !this.operation) throw new GitError("本地状态读取失败，请使用本地刷新重试。");
        await this.reply(panel, message, { state, operation: this.operation ?? null, receipt, warning, preferences });
      } catch (error) { await this.reply(panel, message, undefined, this.errorText(error)); }
      return;
    }
    if (this.lastOperation?.clientId === message.clientId && this.lastOperation.requestId === message.requestId) { await this.post(panel, message.clientId, this.lastOperation); return; }
    if (typeof message.repository === "string" && message.repository !== this.selected) { await this.reply(panel, message, undefined, "仓库已切换，请在当前仓库重试。"); return; }
    const mutations = ["continue", "worktree", "restore", "stage", "unstage", "commit", "rework", "fetchTeam", "fetchReview", "gerritImport", "gerritCompare"];
    const mutation = mutations.includes(message.command);
    const exclusive = !["detail", "diff", "copyHash", "showLog", "showGuide", "diagnostics", "copyDiagnostics"].includes(message.command);
    if (this.operation?.clientId === message.clientId && this.operation.requestId === message.requestId) return;
    if (this.busy && exclusive) { await this.reply(panel, message, undefined, "另一个操作尚未完成，请稍候并核对操作状态。"); return; }
    if (exclusive) { this.busy = true; this.operation = { clientId: message.clientId, requestId: message.requestId, command: message.command, startedAt: new Date().toISOString() }; }
    let response: Response;
    try {
      let value = await this.dispatch(message);
      if (mutation) {
        await vscode.commands.executeCommand("git.refresh").then(undefined, () => {});
        if (!(value && typeof value === "object" && "state" in value)) {
          try { value = { ...(value && typeof value === "object" ? value : {}), state: await this.state() }; }
          catch { value = { ...(value && typeof value === "object" ? value : {}), warning: "操作已完成，但界面刷新失败。请使用本地刷新查看实际结果，无需重复操作。" }; }
        }
      }
      response = { type: "response", requestId: message.requestId, clientId: message.clientId, value };
    } catch (error) {
      this.log.appendLine(new Date().toISOString() + " " + message.command + ": " + this.errorText(error));
      if (mutation) { try { await this.post(panel, message.clientId, { type: "state", value: await this.state() }); } catch { /* The original operation error remains authoritative. */ } }
      response = { type: "response", requestId: message.requestId, clientId: message.clientId, error: this.errorText(error) };
    } finally { if (exclusive) { this.busy = false; this.operation = undefined; } }
    if (exclusive) this.lastOperation = response;
    await this.post(panel, message.clientId, response);
    if (exclusive) this.scheduleRefresh();
  }

  private async post(panel: vscode.WebviewPanel, clientId: string, message: object): Promise<void> {
    if (this.panel !== panel || this.clientId !== clientId) return;
    try { await panel.webview.postMessage({ ...message, clientId }); }
    catch (error) { this.log.appendLine("界面消息：" + this.errorText(error)); }
  }
  private async reply(panel: vscode.WebviewPanel, message: Message, value?: unknown, error?: string): Promise<void> {
    await this.post(panel, message.clientId, { type: "response", requestId: message.requestId, value, error });
  }
  private errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

  private async diagnostics() {
    const checks: { label: string; value: string; status: "ok" | "warning" | "info"; hint?: string }[] = [];
    const repository = this.selected ? this.repositories.get(this.selected) : undefined;
    checks.push(
      { label: "扩展版本", value: String(this.context.extension.packageJSON.version), status: "info" },
      { label: "VS Code", value: vscode.version, status: "info" },
      { label: "运行环境", value: process.platform + "/" + process.arch + " · " + (vscode.env.remoteName || "local"), status: "info" },
      { label: "工作区信任", value: vscode.workspace.isTrusted ? "已信任" : "未信任", status: vscode.workspace.isTrusted ? "ok" : "warning" },
      { label: "仓库发现", value: this.repositories.size + " 个本地仓库", status: repository ? "ok" : "warning", hint: repository ? undefined : "打开 Git 仓库文件夹，或使用上方“打开仓库”。" },
    );
    const git = await runGit(repository?.root ?? this.context.extensionUri.fsPath, ["--version"], { timeout: 8000 }).catch(() => "");
    const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(git);
    const supported = match && (Number(match[1]) > 2 || Number(match[1]) === 2 && Number(match[2]) >= 40);
    checks.push({ label: "Git", value: match ? match[0] : "无法运行", status: supported ? "ok" : "warning", hint: supported ? undefined : "需要 Git 2.40 或更高版本。安装后重新启动 VS Code；远程窗口需在远端安装。" });
    if (repository) {
      const identity = await runGit(repository.root, ["var", "GIT_AUTHOR_IDENT"], { timeout: 8000 }).then(() => true, () => false);
      checks.push({ label: "提交身份", value: identity ? "已配置（具体身份不显示）" : "未就绪", status: identity ? "ok" : "warning", hint: identity ? undefined : "按团队要求配置 Git user.name 和 user.email，再进行提交。" });
      const hook = await runGit(repository.root, ["rev-parse", "--git-path", "hooks/commit-msg"], { timeout: 8000 }).catch(() => "");
      const hookStat = hook.trim() ? await fs.stat(path.resolve(repository.root, hook.trim())).catch(() => undefined) : undefined;
      const hookReady = hookStat?.isFile() && (process.platform === "win32" || Boolean(hookStat.mode & 0o111));
      checks.push({ label: "Gerrit commit-msg hook", value: hookReady ? "已找到（未执行）" : "未找到可执行钩子", status: hookReady ? "ok" : "info", hint: "使用 Gerrit 时，请按你们服务器提供的方法安装 hook；仅检测文件，不验证钩子的功能。" });
      checks.push({ label: "Gerrit 连接", value: this.connection(repository) ? "已配置（地址和身份不显示）" : "未配置（可选）", status: "info", hint: "诊断不会访问远端；连接权限与审核状态以 Gerrit 实际响应为准。" });
    }
    const saved = await this.preferences.read();
    checks.push({ label: "本地界面数据", value: saved.found ? "已建立工作区存储" : "首次使用，修改后自动保存", status: "info", hint: "提交草稿和查看进度保存在 VS Code 当前工作区，不写入仓库，不同步到云端。" });
    return { checkedAt: new Date().toISOString(), checks };
  }

  private async dispatch(message: Message): Promise<unknown> {
    switch (message.command) {
      case "showGuide": await this.showGuide(); return null;
      case "diagnostics": return { diagnostics: await this.diagnostics(), nextView: "diagnostics" };
      case "copyDiagnostics": {
        const report = await this.diagnostics();
        await vscode.env.clipboard.writeText(["Git Workspace Studio diagnostics", ...report.checks.map(check => check.label + ": " + check.value + " [" + check.status + "]")].join("\n"));
        return { message: "已复制诊断摘要；不包含仓库路径、身份、服务器地址或凭据。" };
      }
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
      case "fileHistory": {
        const limit = message.limit ?? 100;
        if (!Number.isSafeInteger(limit)) throw new GitError("文件历史分页参数无效。");
        return { fileHistory: await this.repository().fileHistory(text(message.path, "文件路径", 4096), text(message.ref ?? "HEAD", "起始版本", 512), limit as number), nextView: "fileHistory" };
      }
      case "worktrees": return { worktrees: await this.repository().worktrees() };
      case "openWorktree": {
        const repository = await this.repository().linkedWorktree(text(message.path, "工作树目录", 4096));
        await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(repository.root), { forceNewWindow: true });
        return { message: "已在新窗口打开工作树" };
      }
      case "compare": return { comparison: await this.repository().compare(text(message.from, "起始提交"), text(message.to, "目标提交")), nextView: "comparison" };
      case "preflight": return { preflight: await this.repository().preflight(text(message.target, "审核目标分支", 512)) };
      case "diff": return this.repository().diff(this.diffRequest(message));
      case "nativeDiff": await this.nativeDiff(this.diffRequest(message)); return null;
      case "continue": return this.continueFrom(text(message.hash, "提交编号"), false);
      case "rework": return this.rework(text(message.hash, "提交编号"));
      case "worktree": return this.continueFrom(text(message.hash, "提交编号"), true);
      case "gerritConfigure": return this.configureGerrit();
      case "gerritDisconnect": {
        const repository = this.repository(); const connections = { ...this.context.workspaceState.get<Record<string, GerritConnection>>("gerritConnections", {}) };
        delete connections[repository.root]; await this.context.workspaceState.update("gerritConnections", connections);
        await this.context.secrets.delete(this.secretKey(repository)); return this.state();
      }
      case "gerritList": {
        const repository = this.repository(); const client = await this.gerritClient(repository);
        const offset = message.offset ?? 0; if (!Number.isSafeInteger(offset)) throw new GitError("分页参数无效。");
        return { gerritPage: await client.changes(text(message.query ?? "status:open", "审核查询", 1000), offset as number), gerritRoot: repository.root };
      }
      case "gerritOpen": {
        const client = await this.gerritClient(this.repository());
        if (!Number.isSafeInteger(message.number)) throw new GitError("审核编号无效。");
        await vscode.env.openExternal(vscode.Uri.parse(client.changeUrl(message.number as number))); return null;
      }
      case "gerritImport": case "gerritCompare": return this.importGerrit(message);
      case "restore": return this.restore(text(message.id, "恢复编号"));
      case "stage": { const repository = this.repository(); await this.saveEditors(repository); await repository.stage(names(message.paths)); return { message: "已暂存所选文件" }; }
      case "unstage": await this.repository().unstage(names(message.paths)); return { message: "已取消暂存，文件修改已保留" };
      case "commit": {
        const repository = this.repository();
        await this.saveEditors(repository);
        const hash = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "正在提交（会执行仓库现有钩子和签名配置）" }, () => repository.commit(text(message.message, "提交说明", 20_000)));
        let warning: string | null;
        try { warning = await repository.reviewWarning(hash); }
        catch { warning = "本地提交 " + hash.slice(0, 8) + " 已创建，但审核标识检查未完成。请刷新历史并检查提交说明，无需重复提交。"; }
        return { message: "提交成功 · " + hash.slice(0, 8), hash, warning };
      }
      case "copyHash": await vscode.env.clipboard.writeText(text(message.hash, "提交编号")); return { message: "已复制提交编号" };
      case "showLog": this.log.show(); return null;
      default: throw new GitError("不支持的操作。");
    }
  }

  private diffRequest(message: Message): DiffRequest {
    const scope = text(message.scope, "差异范围");
    if (!["commit", "staged", "working", "range"].includes(scope)) throw new GitError("无效的差异范围。");
    return { scope: scope as DiffScope, path: text(message.path, "文件路径", 4096), hash: message.hash === undefined ? undefined : text(message.hash, "提交编号"), base: message.base === undefined ? undefined : text(message.base, "对比起点") };
  }

  private async saveEditors(repository = this.repository()): Promise<void> {
    const dirty = vscode.workspace.textDocuments.filter(document => document.isDirty && document.uri.scheme === "file" && this.isInside(repository.root, document.uri.fsPath));
    for (const document of dirty) if (!await document.save()) throw new GitError("文件尚未保存，操作已取消。");
  }

  private connection(repository: GitRepository): GerritConnection | null {
    return this.context.workspaceState.get<Record<string, GerritConnection>>("gerritConnections", {})[repository.root] ?? null;
  }

  private secretKey(repository: GitRepository): string { return "gerrit-http-" + createHash("sha256").update(repository.root).digest("hex"); }

  private async gerritClient(repository: GitRepository): Promise<GerritClient> {
    const connection = this.connection(repository); if (!connection) throw new GitError("请先配置此仓库的 Gerrit 连接。");
    return new GerritClient(connection, await this.context.secrets.get(this.secretKey(repository)));
  }

  private async configureGerrit(): Promise<unknown> {
    const repository = this.repository(); const current = this.connection(repository);
    const url = await vscode.window.showInputBox({ title: "Gerrit 连接 · 服务器地址", value: current?.url ?? "", placeHolder: "https://gerrit.example.com", ignoreFocusOut: true, validateInput: value => { try { normalizeGerritUrl(value); return undefined; } catch (error) { return this.errorText(error); } } });
    if (!url) return { cancelled: true };
    const project = await vscode.window.showInputBox({ title: "Gerrit 连接 · 项目名称", value: current?.project ?? "", prompt: "Gerrit 中的完整项目名，例如 team/app。审核查询仅限这个项目。", ignoreFocusOut: true, validateInput: value => !value.trim() || value.length > 500 || /[\r\n\0]/.test(value) ? "请填写有效项目名。" : undefined });
    if (!project) return { cancelled: true };
    const username = await vscode.window.showInputBox({ title: "Gerrit 连接 · HTTP 用户名", value: current?.username ?? "", prompt: "公开项目可留空并匿名读取；私有项目填写 HTTP 用户名。", ignoreFocusOut: true, validateInput: value => /[:\r\n\0]/.test(value) ? "用户名不能包含冒号或换行。" : undefined });
    if (username === undefined) return { cancelled: true };
    let password: string | undefined;
    if (username) {
      const reusable = current?.url === normalizeGerritUrl(url) && current.username === username ? await this.context.secrets.get(this.secretKey(repository)) : undefined;
      password = await vscode.window.showInputBox({ title: "Gerrit 连接 · HTTP 密码", password: true, prompt: reusable ? "输入新 HTTP 密码；留空继续使用已保存的密码。" : "使用 Gerrit 设置中的 HTTP 密码，将保存到编辑器 SecretStorage。", ignoreFocusOut: true });
      if (password === undefined) return { cancelled: true };
      password = password || reusable;
      if (!password) throw new GitError("请填写 Gerrit HTTP 密码。");
    }
    const connection = { url: normalizeGerritUrl(url), project: project.trim(), username: username.trim() };
    new GerritClient(connection, password);
    if (password) await this.context.secrets.store(this.secretKey(repository), password); else await this.context.secrets.delete(this.secretKey(repository));
    await this.context.workspaceState.update("gerritConnections", { ...this.context.workspaceState.get<Record<string, GerritConnection>>("gerritConnections", {}), [repository.root]: connection });
    return { message: "已保存此仓库的 Gerrit 连接，点击查询读取审核", state: await this.state(), nextView: "gerrit" };
  }

  private async importGerrit(message: Message): Promise<unknown> {
    if (!Number.isSafeInteger(message.number) || !Number.isSafeInteger(message.patchSet) || (message.command === "gerritCompare" && !Number.isSafeInteger(message.fromPatchSet))) throw new GitError("审核或 patch set 编号无效。");
    const repository = this.repository(); const client = await this.gerritClient(repository);
    const change = await client.change(message.number as number);
    const revision = change.revisions.find(item => item.number === message.patchSet);
    const previous = message.command === "gerritCompare" ? change.revisions.find(item => item.number === message.fromPatchSet) : null;
    if (!revision || (message.command === "gerritCompare" && !previous)) throw new GitError("所选 patch set 已不可读取，请重新查询审核。");
    const remote = await this.pickRemote(repository); if (!remote) return { cancelled: true };
    const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "导入 Gerrit 审核 " + change.number + " 的所选版本" }, async () => {
      const target = await repository.fetchReview(remote, revision.ref, revision.hash);
      if (previous) await repository.fetchReview(remote, previous.ref, previous.hash);
      return target;
    });
    if (previous) return { comparison: await repository.compare(previous.hash, revision.hash), nextView: "comparison", message: "已比较 patch set " + previous.number + " → " + revision.number };
    this.historyRef = result.ref; this.limit = this.pageSize();
    return { message: "已导入审核 " + change.number + " · patch set " + revision.number, selectedHash: revision.hash, nextView: "history" };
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
    return { message: "已获取 " + remote + " · " + result.changedBranches + " 个远程跟踪分支更新", nextView: "history" };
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
    return { message: "已导入审核 " + result.change + " · patch set " + result.patchSet + "，点选节点可查看变更", selectedHash: result.hash, nextView: "history" };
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
    await this.saveEditors(repository);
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
    await this.saveEditors(repository);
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
    await this.saveEditors(repository);
    const choice = await vscode.window.showWarningMessage("把提交 " + hash.slice(0, 8) + " 重新放入暂存区？", { modal: true,
      detail: "会保存当前现场，在新分支 " + branch + " 上操作，原分支和原提交保留。\n\n基线：" + baseHash.slice(0, 12) + (baseHash === parent ? "（原父提交）" : "（重新应用改动；可能需要解决冲突）") + "\n审核方式：" + (mode.mode === "same-change" ? "继续原审核；保留原 Change-Id，abandon 后需手动 Restore Change。" : "新建审核；移除原标识，提交时运行你们仓库的 commit-msg hook。") + "\n\n可修改代码、重新暂存并提交。本操作只处理本地 Git，不操作 Gerrit 服务。",
    }, "保存现场并重新编辑");
    if (!choice) return { cancelled: true };
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "将历史提交变更放回暂存区" }, () => repository.reworkCommit(hash, branch, mode.mode, true, baseHash));
    return { message: "已将所选提交的改动放入暂存区，请修改后重新暂存并提交", nextView: "workspace" };
  }

  private virtualUri(repository: GitRepository, ref: string, file: string): vscode.Uri {
    return vscode.Uri.from({ scheme: "gws-content", path: "/" + file, query: new URLSearchParams({ repo: repository.root, ref, path: file, ...(ref === "INDEX" ? { revision: String(++this.virtualRevision) } : {}) }).toString() });
  }

  private async nativeDiff(request: DiffRequest): Promise<void> {
    const repository = this.repository(); const descriptor = await repository.diffDescriptor(request);
    const previousPath = descriptor.originalPath ?? request.path;
    let left: vscode.Uri; let right: vscode.Uri;
    if (request.scope === "commit" || request.scope === "range") {
      left = this.virtualUri(repository, descriptor.added || !descriptor.base ? "EMPTY" : descriptor.base, previousPath);
      right = this.virtualUri(repository, descriptor.deleted ? "EMPTY" : request.hash!, request.path);
    } else if (request.scope === "staged") {
      left = this.virtualUri(repository, descriptor.added || !descriptor.base ? "EMPTY" : descriptor.base, previousPath);
      right = this.virtualUri(repository, descriptor.deleted ? "EMPTY" : "INDEX", request.path);
    } else {
      left = this.virtualUri(repository, descriptor.added ? "EMPTY" : "INDEX", previousPath);
      right = descriptor.deleted ? this.virtualUri(repository, "EMPTY", request.path) : vscode.Uri.file(path.join(repository.root, ...request.path.split("/")));
    }
    await vscode.commands.executeCommand("vscode.diff", left, right, path.basename(request.path) + " · " + (request.scope === "range" ? request.base!.slice(0, 8) + " → " + request.hash!.slice(0, 8) : request.scope === "commit" ? request.hash!.slice(0, 8) : request.scope === "staged" ? "暂存区" : "工作区"), { preview: true });
  }

  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(24).toString("base64");
    const resource = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "media", name)).toString();
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src ' + webview.cspSource + ' data:; style-src ' + webview.cspSource + '; script-src \'nonce-' + nonce + '\'; font-src ' + webview.cspSource + ';">' +
      '<link rel="stylesheet" href="' + resource("main.css") + '"><title>Git Workspace Studio</title></head><body>' +
      '<div id="app"><div class="boot"><span class="spinner"></span>正在连接本地 Git 仓库…</div></div>' +
      '<script nonce="' + nonce + '" src="' + resource("graph.js") + '"></script><script nonce="' + nonce + '" src="' + resource("rpc.js") + '"></script><script nonce="' + nonce + '" src="' + resource("review.js") + '"></script><script nonce="' + nonce + '" src="' + resource("main.js") + '"></script></body></html>';
  }

  dispose(): void { if (this.refreshing) clearTimeout(this.refreshing); this.panel?.dispose(); for (const item of this.watches.values()) item.dispose(); for (const item of this.subscriptions) item.dispose(); }
}

export async function activate(context: vscode.ExtensionContext): Promise<Studio | undefined> {
  const studio = new Studio(context);
  context.subscriptions.push(studio, vscode.window.registerTreeDataProvider("gitWorkspaceStudio.launcher", new Launcher()),
    vscode.commands.registerCommand("gitWorkspaceStudio.open", () => studio.open()),
    vscode.commands.registerCommand("gitWorkspaceStudio.fileHistory", (uri?: vscode.Uri) => studio.showFileHistory(uri)),
    vscode.commands.registerCommand("gitWorkspaceStudio.guide", () => studio.showGuide()),
    vscode.commands.registerCommand("gitWorkspaceStudio.diagnostics", () => studio.showDiagnostics()),
    vscode.commands.registerCommand("gitWorkspaceStudio.refresh", () => studio.refresh()));
  await studio.initialize();
  // The isolated extension test runner exercises the real message handler without adding production commands.
  return context.extensionMode === vscode.ExtensionMode.Test ? studio : undefined;
}

export function deactivate(): void { /* Disposables are owned by the extension context. */ }
