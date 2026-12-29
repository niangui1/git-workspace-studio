const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { createRequire } = require("node:module");

function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function fixture(storage = new Map()) {
  const messages = [], panels = [];
  const disposable = { dispose() {} };
  const uri = value => ({ toString: () => String(value) });
  const vscode = { StatusBarAlignment: { Left: 1 }, ViewColumn: { One: 1 }, version: "1.95.0", env: {},
    workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => fallback }), registerTextDocumentContentProvider: () => disposable },
    window: { createOutputChannel: () => ({ ...disposable, appendLine() {} }), createStatusBarItem: () => ({ ...disposable, show() {} }),
      createWebviewPanel: () => {
        let onDispose; const panel = { visible: true, webview: { cspSource: "test:", asWebviewUri: value => value,
          onDidReceiveMessage: () => disposable, postMessage: async message => { messages.push({ panel, ...message }); return true; } },
          onDidDispose: callback => { onDispose = callback; return disposable; }, onDidChangeViewState: () => disposable, reveal() {}, dispose() { onDispose?.(); } };
        panels.push(panel); return panel;
      } },
    Uri: { joinPath: (_, ...parts) => uri(parts.join("/")) }, commands: { executeCommand: async () => undefined } };
  const filename = path.resolve(__dirname, "../dist/extension.js"), realRequire = createRequire(filename);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), { exports: module.exports, module, require: name => name === "vscode" ? vscode : realRequire(name), URLSearchParams, setTimeout, clearTimeout, process, console }, { filename });
  const workspaceState = { get: (key, fallback) => storage.has(key) ? structuredClone(storage.get(key)) : fallback, update: async (key, value) => { storage.set(key, structuredClone(value)); } };
  const studio = new module.exports.Studio({ extensionUri: { ...uri("extension"), fsPath: path.resolve(__dirname, "..") }, extension: { id: "local-workbench.git-workspace-studio", packageJSON: { version: "test" } }, workspaceState });
  studio.state = async () => ({ revision: 1, snapshot: { root: "repo" } });
  studio.selected = "repo";
  const request = (command, requestId, clientId = "current-client-123", extra = {}) => ({ command, requestId, clientId, repository: "repo", ...extra });
  const send = async (command, id, clientId, extra) => studio.receive(request(command, id, clientId, extra), studio.panel);
  return { studio, vscode, messages, panels, send, request, storage, workspaceState };
}

test("closing and reopening a panel cannot deliver an old operation response to its replacement", async t => {
  const f = fixture(); t.after(() => f.studio.dispose()); await f.studio.open(); await f.send("bootstrap", 1);
  const original = f.panels[0], work = deferred(); f.studio.dispatch = () => work.promise;
  const running = f.send("commit", 2); original.dispose(); await f.studio.open();
  await f.send("bootstrap", 2, "replacement-client-456");
  const bootstrap = f.messages.at(-1); assert.equal(bootstrap.value.operation.command, "commit"); assert.equal(bootstrap.value.state, undefined);
  work.resolve({ hash: "original-result" }); await running;
  assert.equal(f.messages.filter(message => message.panel === f.panels[1] && message.value?.hash).length, 0);
  await f.send("sync", 3, "replacement-client-456");
  assert.equal(f.messages.at(-1).value.operation, null); assert.equal(f.messages.at(-1).value.state.snapshot.root, "repo");
  const count = f.messages.length; await f.studio.receive(f.request("stage", 4), original); assert.equal(f.messages.length, count);
});

test("a new client session on the same panel is isolated while an old operation completes", async t => {
  const f = fixture(); t.after(() => f.studio.dispose()); await f.studio.open(); await f.send("bootstrap", 1);
  const work = deferred(); let calls = 0; f.studio.dispatch = () => { calls++; return work.promise; };
  const running = f.send("stage", 2); await f.send("bootstrap", 1, "reloaded-client-456");
  await f.send("commit", 3); assert.equal(calls, 1);
  work.resolve({ message: "old success" }); await running;
  assert.equal(f.messages.some(message => message.value?.message === "old success"), false);
  await f.send("sync", 2, "reloaded-client-456"); assert.equal(f.messages.at(-1).value.receipt, undefined);
});

test("lost mutation results are recoverable and active or latest requests are not repeated", async t => {
  const f = fixture(); t.after(() => f.studio.dispose()); await f.studio.open(); await f.send("bootstrap", 1);
  const work = deferred(); let calls = 0; f.studio.dispatch = () => { calls++; return work.promise; };
  const running = f.send("commit", 2); await f.send("commit", 2);
  await f.send("restore", 3); assert.match(f.messages.at(-1).error, /另一个操作尚未完成/);
  await f.send("sync", 4, undefined, { waitingFor: 2 }); assert.equal(f.messages.at(-1).value.operation.command, "commit");
  work.resolve({ hash: "created-once" }); await running;
  await f.send("sync", 5, undefined, { waitingFor: 2 });
  assert.equal(f.messages.at(-1).value.receipt.value.hash, "created-once"); assert.equal(f.messages.at(-1).value.operation, null);
  await f.send("commit", 2); assert.equal(calls, 1); assert.equal(f.messages.at(-1).value.hash, "created-once");
});

test("revoked workspace trust and repository changes return explicit errors without dispatch", async t => {
  const f = fixture(); t.after(() => f.studio.dispose()); await f.studio.open(); await f.send("bootstrap", 1);
  let calls = 0; f.studio.dispatch = async () => { calls++; };
  f.vscode.workspace.isTrusted = false; await f.send("stage", 2); assert.match(f.messages.at(-1).error, /尚未受信任/);
  f.vscode.workspace.isTrusted = true; await f.send("stage", 3, undefined, { repository: "closed-repo" });
  assert.match(f.messages.at(-1).error, /仓库已切换/); assert.equal(calls, 0);
});

test("scheduled state reads keep their original panel and session identity", async t => {
  const f = fixture(); t.after(() => f.studio.dispose()); await f.studio.open(); await f.send("bootstrap", 1);
  const read = deferred(); f.studio.state = () => read.promise; const refresh = f.studio.refresh();
  f.panels[0].dispose(); await f.studio.open(); f.studio.clientId = "replacement-client-456";
  const before = f.messages.length; read.resolve({ revision: 10, snapshot: { root: "old-state" } }); await refresh;
  assert.equal(f.messages.length, before);
});

test("saving an editor cannot redirect a stage operation into a different repository", async t => {
  const f = fixture(); t.after(() => f.studio.dispose()); await f.studio.open(); await f.send("bootstrap", 1);
  const staged = [];
  f.studio.repositories = new Map([["repo", { root: "repo", stage: async paths => staged.push({ root: "repo", paths }) }], ["other", { root: "other", stage: async () => assert.fail("Wrong repository was staged") }]]);
  f.vscode.workspace.textDocuments = [{ isDirty: true, uri: { scheme: "file", fsPath: path.resolve("repo/file.txt") },
    save: async () => { f.studio.selected = "other"; return true; } }];
  await f.send("stage", 2, undefined, { paths: ["file.txt"] });
  assert.equal(staged.length, 1); assert.equal(staged[0].root, "repo"); assert.equal(staged[0].paths[0], "file.txt");
});

test("a completed mutation receipt remains available when the subsequent state read fails", async t => {
  const f = fixture(); t.after(() => f.studio.dispose()); await f.studio.open(); await f.send("bootstrap", 1);
  f.studio.dispatch = async () => ({ hash: "success-before-refresh-error" });
  f.studio.state = async () => { throw new Error("repository unavailable"); };
  await f.send("commit", 2); await f.send("sync", 3, undefined, { waitingFor: 2 });
  const response = f.messages.at(-1); assert.equal(response.error, undefined);
  assert.equal(response.value.receipt.value.hash, "success-before-refresh-error"); assert.equal(response.value.operation, null);
  assert.match(response.value.warning, /本地状态刷新失败/);
});

test("worktree opening verifies repository membership before opening a new editor window", async t => {
  const f = fixture(); t.after(() => f.studio.dispose()); await f.studio.open(); await f.send("bootstrap", 1);
  const calls = []; f.vscode.Uri.file = fsPath => ({ scheme: "file", fsPath }); f.vscode.commands.executeCommand = async (...args) => { calls.push(args); };
  const roots = []; f.studio.repositories = new Map([["repo", { linkedWorktree: async directory => { roots.push(directory); if (directory !== "registered") throw new Error("unregistered worktree"); return { root: "verified-root" }; } }]]);
  await f.send("openWorktree", 2, undefined, { path: "unregistered" }); assert.match(f.messages.at(-1).error, /unregistered/); assert.equal(calls.length, 0);
  await f.send("openWorktree", 3, undefined, { path: "registered" });
  assert.deepEqual(roots, ["unregistered", "registered"]); assert.equal(calls[0][0], "vscode.openFolder"); assert.equal(calls[0][1].fsPath, "verified-root"); assert.equal(calls[0][2].forceNewWindow, true);
});

test("host storage survives panel disposal and extension recreation without replacing a Git operation receipt", async t => {
  const storage = new Map(), f = fixture(storage); t.after(() => f.studio.dispose()); await f.studio.open(); await f.send("bootstrap", 1);
  assert.equal(f.messages.at(-1).value.preferences.found, false);
  f.studio.dispatch = async () => ({ hash: "kept-receipt" }); await f.send("commit", 2);
  const value = { drafts: { ["repo\0main\0"]: "retained draft" }, reviews: [{ key: JSON.stringify(["repo", "commit", "", "hash"]), paths: ["a.ts"] }] };
  await f.send("savePreferences", 3, undefined, { sequence: 2, value });
  await f.send("savePreferences", 4, undefined, { sequence: 1, value: { drafts: { obsolete: "old" } } });
  assert.equal(f.messages.at(-1).value.stale, true);
  await f.send("sync", 5, undefined, { waitingFor: 2 }); assert.equal(f.messages.at(-1).value.receipt.value.hash, "kept-receipt");
  f.panels[0].dispose(); await f.studio.open(); await f.send("bootstrap", 1, "new-panel-client-456");
  assert.equal(f.messages.at(-1).value.preferences.state.drafts["repo\0main\0"], "retained draft");
  const recreated = fixture(storage); t.after(() => recreated.studio.dispose()); await recreated.studio.open(); await recreated.send("bootstrap", 1);
  assert.equal(recreated.messages.at(-1).value.preferences.state.reviews[0].paths[0], "a.ts");
});

test("background persistence is allowed during a Git operation and a replacement waits for accepted storage", async t => {
  const f = fixture(); t.after(() => f.studio.dispose()); await f.studio.open(); await f.send("bootstrap", 1);
  const git = deferred(), disk = deferred(); f.studio.dispatch = () => git.promise;
  const running = f.send("commit", 2); const update = f.workspaceState.update;
  f.workspaceState.update = async (...args) => { await disk.promise; return update(...args); };
  const saving = f.send("savePreferences", 3, undefined, { sequence: 1, value: { drafts: { main: "latest" } } });
  f.panels[0].dispose(); await f.studio.open(); let connected = false;
  const bootstrap = f.send("bootstrap", 1, "replacement-client-456").then(() => { connected = true; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(connected, false);
  disk.resolve(); await saving; await bootstrap;
  assert.equal(f.messages.at(-1).value.preferences.state.drafts.main, "latest"); assert.equal(f.messages.at(-1).value.operation.command, "commit");
  git.resolve({ hash: "created" }); await running;
});

test("diagnostics summarize configuration without exposing repository paths, identity or server details", async t => {
  const f = fixture(); t.after(() => f.studio.dispose());
  let clipboard = ""; f.vscode.version = "1.95.0"; f.vscode.env = { clipboard: { writeText: async value => { clipboard = value; } } };
  f.studio.selected = "private-repository-name"; f.studio.repositories = new Map([[f.studio.selected, { root: __dirname }]]);
  f.studio.connection = () => ({ url: "https://private-server.example", username: "private-user" });
  const result = await f.studio.dispatch({ command: "diagnostics" });
  assert.ok(result.diagnostics.checks.some(check => check.label === "Git"));
  await f.studio.dispatch({ command: "copyDiagnostics" });
  for (const secret of [__dirname, "private-server.example", "private-user", "private-repository-name"]) {
    assert.equal(JSON.stringify(result).includes(secret), false); assert.equal(clipboard.includes(secret), false);
  }
});
