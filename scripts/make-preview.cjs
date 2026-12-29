const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const root = path.resolve(__dirname, "..");
const hash = n => createHash("sha1").update("example-commit-" + n).digest("hex");
const specs = [
  [15, [14], "feat: 为历史开发增加工作现场恢复入口", "HEAD -> work/history-panel"],
  [14, [12, 13], "Merge branch 'feat/commit-graph'", ""],
  [13, [11], "feat: 绘制分支关系与合并节点", "feat/commit-graph"],
  [12, [11], "fix: 在切换版本前检查未保存的修改", "main"],
  [11, [10], "feat: 支持从提交创建独立工作树", ""],
  [10, [8, 9], "Merge branch 'feat/diff-viewer'", ""],
  [9, [7], "feat: 增加文件差异预览与原生对比", "feat/diff-viewer"],
  [8, [7], "style: 完善工作区更改列表与状态标签", ""],
  [7, [6], "feat: 支持按分支筛选提交历史", "tag: v0.1.0"],
  [6, [5], "feat: 暂存、取消暂存与提交更改", ""],
  [5, [4], "refactor: 将 Git 命令集中到操作层", ""],
  [4, [3], "test: 为工作现场恢复增加集成验证", ""],
  [3, [2], "feat: 创建提交详情面板", ""],
  [2, [1], "style: 建立编辑器主题与基础布局", ""],
  [1, [], "chore: 初始化 Git Workspace Studio", ""],
];
const commits = specs.map(([n, parents, subject, ref]) => ({ hash: hash(n), parents: parents.map(hash), subject, refs: ref ? [ref] : [], author: n % 3 === 0 ? "Workspace Team" : "You", date: "2026-12-" + String(22 + Math.floor(n / 3)).padStart(2, "0") + "T10:" + String(n * 3 % 60).padStart(2, "0") + ":00+08:00" }));
const files = [{ path: "src/workspace/recovery.ts", status: "M", additions: 12, deletions: 3 }, { path: "src/components/history-panel.ts", status: "M", additions: 28, deletions: 7 }, { path: "test/recovery.test.ts", status: "A", additions: 54, deletions: 0 }];
const patch = "diff --git a/src/workspace/recovery.ts b/src/workspace/recovery.ts\nindex 61df821..a7b1c2e 100644\n--- a/src/workspace/recovery.ts\n+++ b/src/workspace/recovery.ts\n@@ -18,8 +18,14 @@ export async function restoreWorkspace(id: string) {\n   const checkpoint = await findCheckpoint(id);\n   const current = await repository.status();\n \n-  await repository.switch(checkpoint.branch);\n+  // 返回之前，先保留当前工作现场\n+  await saveCheckpoint(current);\n+  await repository.switch(checkpoint.originalBranch);\n \n-  return { restored: true };\n+  if (checkpoint.stashHash) {\n+    await repository.applyStash(checkpoint.stashHash, {\n+      restoreIndex: true,\n+    });\n+  }\n+  return { restored: true, backupRetained: true };\n }";
const state = { version: require("../package.json").version, revision: 1, gerrit: null, repositories: [{ root: "D:\\projects\\demo-repository", name: "demo-repository" }], maxLimit: 3000, snapshot: {
  root: "D:\\projects\\demo-repository", name: "demo-repository", commits, limit: 150, historyRef: "all", hasMore: false, activeRework: null,
  refs: [{ name: "main", fullName: "refs/heads/main", hash: hash(12), kind: "branch" }, { name: "work/history-panel", fullName: "refs/heads/work/history-panel", hash: hash(15), kind: "branch" }, { name: "feat/commit-graph", fullName: "refs/heads/feat/commit-graph", hash: hash(13), kind: "branch" }, { name: "v0.1.0", fullName: "refs/tags/v0.1.0", hash: hash(7), kind: "tag" }],
  comparisonRef: "", team: { remotes: ["origin"], upstream: "refs/remotes/origin/main", lastFetch: null, comparison: { ref: "refs/remotes/origin/main", ahead: 3, behind: 0, localOnly: [hash(15), hash(14), hash(13)], otherOnly: [], limited: false } },
  status: { branch: "work/history-panel", head: hash(15), operation: null, files: [
    { path: "src/workspace/recovery.ts", index: " ", worktree: "M", staged: false, unstaged: true, conflict: false },
    { path: "src/components/history-panel.ts", index: "M", worktree: " ", staged: true, unstaged: false, conflict: false },
    { path: "test/recovery.test.ts", index: "?", worktree: "?", staged: false, unstaged: true, conflict: false },
  ] },
  checkpoints: [{ id: "1798512000000-a1b2c3d4", createdAt: "2026-12-29T09:40:00+08:00", root: "D:\\projects\\demo-repository", kind: "continue", originalHead: hash(12), originalBranch: "main", targetHash: hash(12), newBranch: "work/history-panel", stashHash: "e3a7a1fc42b8498412f7d32fbb859bb74d37b3d1", state: "switched" }],
} };
function shim(initial, commitFiles, examplePatch) {
  let state = structuredClone(initial), saved = structuredClone(window.__gwsPreviewSaved || {}), lastOperation = null, operation = null;
  let hostSaved = window.__gwsPreviewHostSaved ? structuredClone(window.__gwsPreviewHostSaved) : undefined, preferenceSequence = 0;
  window.__gwsPreviewRequests = [];
  const allCommits = state.snapshot.commits;
  const remoteRef = { name: "origin/main", fullName: "refs/remotes/origin/main", hash: initial.snapshot.refs[0].hash, kind: "remote" };
  state.snapshot.refs.push(remoteRef);
  function reviewHash(number, patchSet) { return number === 12345 && patchSet === 2 ? "c0de" + "0".repeat(36) : "d" + number.toString(16).padStart(35, "0") + String(patchSet).padStart(4, "0"); }
  function review(number, status) {
    return { number, changeId: "I" + reviewHash(number, 1), subject: number === 12345 ? "feat: 同事待审的 Gerrit patch set" : "fix: 团队审核示例 " + number, project: state.gerrit.project, branch: "main", status: status || "NEW", owner: "Workspace Team", updated: "2026-12-29 11:30:00", insertions: 94, deletions: 10, currentRevision: reviewHash(number, 3), revisions: [3, 2, 1].map(function (n) { return { hash: reviewHash(number, n), number: n, ref: "refs/changes/" + String(number).slice(-2) + "/" + number + "/" + n }; }), labels: [{ name: "Code-Review", value: status === "ABANDONED" ? "-1" : "+1" }, { name: "Verified", value: "通过" }] };
  }
  function importReview(number, patchSet) {
    const hash = reviewHash(number, patchSet), ref = "refs/git-workspace-reviews/origin/" + number + "/" + patchSet;
    if (!allCommits.some(function (c) { return c.hash === hash; })) {
      allCommits.unshift({ hash, parents: [remoteRef.hash], subject: number === 12345 ? "feat: 同事待审的 Gerrit patch set" : "fix: 团队审核示例 " + number, author: "Workspace Team", date: "2026-12-29T11:35:00+08:00", refs: ["origin/" + number + "/" + patchSet] });
      state.snapshot.refs.push({ name: "origin/" + number + "/" + patchSet, fullName: ref, hash, kind: "review" });
    }
    return { hash, ref };
  }
  function compare(from, to) { return { from: allCommits.find(function (c) { return c.hash === from; }), to: allCommits.find(function (c) { return c.hash === to; }), files: from === to ? [] : commitFiles }; }
  function ancestors(hash) {
    const seen = new Set(), queue = [hash], map = new Map(allCommits.map(function (c) { return [c.hash, c]; }));
    while (queue.length) { const value = queue.pop(); if (!value || seen.has(value)) continue; seen.add(value); const c = map.get(value); if (c) queue.push.apply(queue, c.parents); }
    return seen;
  }
  function updateSnapshot() {
    const s = state.snapshot, comparison = s.team.comparison;
    const ref = s.refs.find(function (r) { return r.fullName === (s.comparisonRef || s.team.upstream); });
    const local = ancestors(s.status.head), other = ancestors(ref && ref.hash);
    comparison.ref = ref ? ref.fullName : null;
    comparison.localOnly = ref ? Array.from(local).filter(function (hash) { return !other.has(hash); }) : [];
    comparison.otherOnly = ref ? Array.from(other).filter(function (hash) { return !local.has(hash); }) : [];
    comparison.ahead = ref ? comparison.localOnly.length : null; comparison.behind = ref ? comparison.otherOnly.length : null;
    const scope = s.historyRef === "HEAD" ? s.status.head : (s.refs.find(function (r) { return r.fullName === s.historyRef; }) || {}).hash;
    const included = ancestors(scope); s.commits = s.historyRef === "all" ? allCommits.slice() : allCommits.filter(function (c) { return included.has(c.hash); });
  }
  window.acquireVsCodeApi = function () { return { getState: function () { return saved; }, setState: function (value) { saved = value; window.__gwsPreviewSaved = value; }, postMessage: function (message) {
    window.__gwsPreviewRequests.push(structuredClone(message));
    message = structuredClone(message);
    const passive = ["bootstrap", "sync", "detail", "diff", "copyHash", "showLog", "savePreferences", "showGuide", "diagnostics", "copyDiagnostics"].includes(message.command);
    if (!passive) operation = { requestId: message.requestId, clientId: message.clientId, command: message.command };
    if (message.command === "bootstrap" && window.__gwsPreviewEarlyState) setTimeout(function () { window.postMessage({ type: "state", clientId: message.clientId, value: structuredClone(state) }, "*"); }, 30);
    if (message.command === "savePreferences" && message.sequence > preferenceSequence && !window.__gwsPreviewSaveFailure) {
      preferenceSequence = message.sequence; hostSaved = structuredClone(message.value); window.__gwsPreviewHostSaved = structuredClone(hostSaved);
    }
    setTimeout(function () {
      if (message.command === "savePreferences" && window.__gwsPreviewSaveFailure) { window.postMessage({ type: "response", requestId: message.requestId, clientId: message.clientId, error: "预览：本地存储写入失败" }, "*"); return; }
      const s = state.snapshot; let value = null;
      switch (message.command) {
        case "bootstrap": case "sync": value = { state: operation ? undefined : state, operation, receipt: lastOperation && lastOperation.clientId === message.clientId && lastOperation.requestId === message.waitingFor ? lastOperation : undefined, preferences: { found: hostSaved !== undefined, state: hostSaved || {} } }; break;
        case "savePreferences": value = { pruned: false }; break;
        case "showGuide": value = { message: "预览：扩展中会打开 VS Code 使用引导" }; break;
        case "copyDiagnostics": value = { message: "预览：已生成不含路径与身份的诊断摘要" }; break;
        case "diagnostics": value = { nextView: "diagnostics", diagnostics: { checkedAt: new Date().toISOString(), checks: [
          { label: "扩展版本", value: state.version, status: "info" }, { label: "VS Code", value: "示例宿主", status: "info" },
          { label: "Git", value: "git version 2.47.0（示例）", status: "ok" }, { label: "提交身份", value: "已配置（具体身份不显示）", status: "ok" },
          { label: "Gerrit commit-msg hook", value: "未找到可执行钩子", status: "info", hint: "使用 Gerrit 时，按服务器说明安装 hook；此处仅为示例。" },
          { label: "本地界面数据", value: "已建立工作区存储", status: "info", hint: "草稿和查看进度保存在当前工作区。" }
        ] } }; break;
        case "refresh": case "selectRepository": case "addRepository": case "loadMore": value = state; break;
        case "historyRef": s.historyRef = message.ref; value = state; break;
        case "comparisonRef": s.comparisonRef = message.ref; value = state; break;
        case "fetchTeam": {
          const hash = "b0b0" + "0".repeat(36);
          if (!allCommits.some(function (c) { return c.hash === hash; })) allCommits.splice(1, 0, { hash, parents: [initial.snapshot.refs[0].hash], subject: "feat: 同事新增团队协作说明", author: "Workspace Team", date: "2026-12-29T11:30:00+08:00", refs: ["origin/main"] });
          remoteRef.hash = hash; s.team.lastFetch = { remote: "origin", at: new Date().toISOString(), changedBranches: 1 }; s.historyRef = "all";
          value = { message: "预览：已获取同事的示例提交", nextView: "history", state }; break;
        }
        case "fetchReview": {
          const hash = "c0de" + "0".repeat(36), ref = "refs/git-workspace-reviews/origin/12345/2";
          if (!allCommits.some(function (c) { return c.hash === hash; })) {
            allCommits.unshift({ hash, parents: [remoteRef.hash], subject: "feat: 同事待审的 Gerrit patch set", author: "Workspace Team", date: "2026-12-29T11:35:00+08:00", refs: ["origin/12345/2"] });
            s.refs.push({ name: "origin/12345/2", fullName: ref, hash, kind: "review" });
          }
          s.historyRef = ref; value = { message: "预览：已导入审核 12345 的 patch set 2；真实扩展会输入审核引用", selectedHash: hash, nextView: "history", state }; break;
        }
        case "detail": { const commit = allCommits.find(function (c) { return c.hash === message.hash; }); value = { commit, body: commit.subject + "\n\n保存暂存区与未完成修改，让每次历史探索都能回到原点。", base: commit.parents[0] || null, files: commitFiles }; break; }
        case "fileHistory": {
          const entries = allCommits.slice(0, 4).map(function (commit, index) { return { commit, path: index > 1 ? "src/legacy/history-panel.ts" : message.path, originalPath: index === 1 ? "src/legacy/history-panel.ts" : undefined, status: index === 1 ? "R" : index === 3 ? "A" : "M" }; });
          value = { fileHistory: { root: s.root, path: message.path, ref: message.ref, startHash: /^[a-f0-9]{40}$/.test(message.ref) ? message.ref : s.status.head, entries, limit: message.limit, hasMore: false }, nextView: "fileHistory" }; break;
        }
        case "worktrees": value = { worktrees: { root: s.root, total: 3, limited: false, checkedAt: new Date().toISOString(), items: [
          { path: s.root, branch: "refs/heads/" + s.status.branch, head: s.status.head, current: true, bare: false, detached: false, locked: null, prunable: null, files: s.status.files.length, staged: s.status.files.filter(function (f) { return f.staged; }).length, conflicts: 0 },
          { path: "D:/projects/demo-review", branch: "refs/heads/review/fix-base", head: allCommits[2].hash, current: false, bare: false, detached: false, locked: "保留待审现场", prunable: null, files: 2, staged: 1, conflicts: 0 },
          { path: "D:/projects/old-worktree", branch: "refs/heads/work/old", head: allCommits[4].hash, current: false, bare: false, detached: false, locked: null, prunable: "目录已被移动或删除", files: null, staged: null, conflicts: null }
        ] } }; break;
        case "openWorktree": value = { message: "预览：扩展中会在新窗口打开 " + message.path }; break;
        case "compare": value = { comparison: compare(message.from, message.to), nextView: "comparison" }; break;
        case "preflight": {
          const target = s.refs.find(function (ref) { return ref.fullName === message.target; });
          value = { preflight: { root: s.root, branch: s.status.branch, head: s.status.head, target: message.target, targetHash: target.hash, mergeBases: [target.hash], total: 3, behind: 1, dirty: s.status.files.length, operation: null, limited: false, commits: allCommits.slice(0, 3).reverse().map(function (commit, index) { return { commit, changeIds: index === 0 ? [] : ["I" + "1".repeat(40)], issues: index === 0 ? ["缺少有效 Gerrit 审核标识"] : ["此检查范围内多个提交复用同一审核标识"] }; }) } }; break;
        }
        case "gerritConfigure": state.gerrit = { url: "https://gerrit.example.test", project: state.gerrit ? "team/another-project" : "team/demo", username: "preview-user" }; value = { state, nextView: "gerrit", message: "预览：已配置示例 Gerrit 连接" }; break;
        case "gerritDisconnect": state.gerrit = null; value = state; break;
        case "gerritList": {
          const changes = message.query.includes("abandoned") ? [review(12347, "ABANDONED")] : message.offset ? [review(12348)] : [review(12345), review(12346)];
          value = { gerritRoot: s.root, gerritPage: { changes, more: !message.query.includes("abandoned") && !message.offset, next: (message.offset || 0) + changes.length } }; break;
        }
        case "gerritOpen": value = { message: "预览：实际扩展会打开 Gerrit 审核页面" }; break;
        case "gerritImport": { const imported = importReview(message.number, message.patchSet); s.historyRef = imported.ref; value = { state, selectedHash: imported.hash, nextView: "history", message: "预览：已导入所选版本" }; break; }
        case "gerritCompare": { const from = importReview(message.number, message.fromPatchSet), to = importReview(message.number, message.patchSet); value = { state, comparison: compare(from.hash, to.hash), nextView: "comparison" }; break; }
        case "diff": value = { title: message.path, patch: examplePatch, binary: false }; break;
        case "stage": message.paths.forEach(function (p) { const f = s.status.files.find(function (f) { return f.path === p; }); f.staged = true; f.unstaged = false; f.index = f.index === "?" ? "A" : "M"; f.worktree = " "; }); value = { message: "示例文件已暂存" }; break;
        case "unstage": message.paths.forEach(function (p) { const f = s.status.files.find(function (f) { return f.path === p; }); f.staged = false; f.unstaged = true; f.index = " "; f.worktree = "M"; }); value = { message: "示例文件已取消暂存" }; break;
        case "commit": { const c = { hash: "acbd" + "0".repeat(36), parents: [s.status.head], subject: message.message, refs: ["HEAD -> " + s.status.branch], author: "You", date: "2026-12-29T11:20:00+08:00" }; allCommits.unshift(c); s.status.head = c.hash; s.status.files = s.status.files.filter(function (f) { return !f.staged; }); s.activeRework = null; value = { message: "示例提交成功（预览不会操作真实 Git）", hash: c.hash }; break; }
        case "copyHash": value = { message: "预览：提交编号 " + message.hash.slice(0, 12) }; break;
        case "restore": s.status.branch = "main"; s.checkpoints.find(function (c) { return c.id === message.id; }).state = "restored"; value = { message: "示例工作现场已恢复" }; break;
        case "continue": value = { message: "扩展内会弹出新分支名称与保存现场确认框；此处为界面预览。" }; break;
        case "rework": {
          const commit = s.commits.find(function (c) { return c.hash === message.hash; });
          s.status.branch = "review/retry"; s.status.head = commit.parents[0];
          s.status.files = commitFiles.map(function (f) { return { path: f.path, index: f.status, worktree: " ", staged: true, unstaged: false, conflict: false }; });
          s.activeRework = { id: "preview-rework", sourceHash: commit.hash, baseHash: commit.parents[0], mode: "new-change", originalChangeId: "I" + "1".repeat(40), message: commit.subject + "\n\n重新修改后新建 Gerrit 审核。" };
          value = { message: "预览：提交改动已放回暂存区，真实扩展中可选基线和审核方式。", nextView: "workspace", state }; break;
        }
        case "worktree": value = { message: "扩展内会选择父目录并创建真实 Git worktree；此处为界面预览。" }; break;
        case "nativeDiff": value = { message: "在编辑器安装扩展后，可打开原生左右对比。" }; break;
      }
      if (window.__gwsPreviewViewRequestAfter === message.command) state.viewRequest = { id: "preview-view-request", view: "diagnostics" };
      state.revision++; updateSnapshot();
      if (["stage", "unstage", "commit", "restore"].includes(message.command)) value.state = state;
      const response = { type: "response", requestId: message.requestId, clientId: message.clientId, value: structuredClone(value) };
      if (!passive) { lastOperation = response; operation = null; }
      if (window.__gwsPreviewStateBeforeReply && message.command === "commit") window.postMessage({ type: "state", clientId: message.clientId, value: structuredClone(state) }, "*");
      if (!(window.__gwsPreviewDropResponses || []).includes(message.command)) window.postMessage(response, "*");
    }, (window.__gwsPreviewDelays || {})[message.command] || 80);
  } }; };
}
const script = "(" + shim.toString() + ")(" + JSON.stringify(state) + "," + JSON.stringify(files) + "," + JSON.stringify(patch) + ");";
const html = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Git Workspace Studio</title><style>' + fs.readFileSync(path.join(root, "media/main.css"), "utf8") + '\n.preview-note{padding:7px 15px;text-align:center;background:#21362e;color:#a2d9bf;font:11px "Segoe UI",sans-serif;letter-spacing:.4px}.shell{min-height:calc(100vh - 29px)}.sidebar{height:calc(100vh - 29px)}</style></head><body><div class="preview-note">交互预览 · 示例仓库 · 不会访问或修改你的本地 Git</div><div id="app"></div><script>' + script + '</script><script>' + fs.readFileSync(path.join(root, "media/graph.js"), "utf8") + '</script><script>' + fs.readFileSync(path.join(root, "media/rpc.js"), "utf8") + '</script><script>' + fs.readFileSync(path.join(root, "media/review.js"), "utf8") + '</script><script>' + fs.readFileSync(path.join(root, "media/main.js"), "utf8") + '</script></body></html>';
const output = path.join(root, "test-results"); fs.mkdirSync(output, { recursive: true }); fs.writeFileSync(path.join(output, "preview.html"), html);
console.log(path.join(output, "preview.html"));
