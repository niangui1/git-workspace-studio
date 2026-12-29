(function () {
  "use strict";
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  let selectionVersion = 0, diffVersion = 0;
  let data = null, view = "history", selectedHash = null, detail = null, diff = null, diffSpec = null;
  let busy = true, busyText = "连接本地仓库", error = "", search = "", authorFilter = "", relationFilter = "all", loadingDetail = false;
  let recovery = null, synchronizing = false, recoveryTimer = null, closed = false, pendingCommit = null;
  const rpc = new GwsRpc.Client({ send: function (message) { vscode.postMessage(message); }, onSlow: function (message) {
    recovery = message; busyText = "等待操作结果"; render(); void synchronize();
  } });
  let appliedRevision = 0, comparison = null, anchorHash = null, gerritPage = null, gerritQuery = "status:open", loadedGerritQuery = "";
  const reviewSelections = new Map();
  let preflight = null, preflightTarget = "";
  let fileHistory = null, fileHistoryPath = "", fileHistoryRef = "HEAD", worktrees = null, worktreesPending = false, fileRequestPending = null, lastFileRequest = "";
  const savedState = vscode.getState() || {};
  const savedDrafts = Object.assign(Object.create(null), savedState.drafts || {});
  let reviews = new GwsReview.Store(savedState.reviews);
  let onboardingDismissed = savedState.onboardingDismissed === true, onboardingTouched = false;
  let persistenceReady = false, saveSequence = 0, savedSequence = 0, persistenceError = "", persistenceNote = "";
  const touchedDrafts = new Set(), touchedReviews = new Set();
  let diagnostics = null, diagnosticsPending = false, lastViewRequest = "", pendingViewRequest = "", focusMemory = null;
  let draft = "", draftKey = "";
  function localPreferences() { return { drafts: Object.assign(Object.create(null), savedDrafts), reviews: reviews.toJSON(), onboardingDismissed: onboardingDismissed }; }
  function storageStatus() { return persistenceError || persistenceNote || (!persistenceReady ? "正在读取本地界面数据" : savedSequence < saveSequence ? "正在保存草稿与查看进度…" : "草稿与查看进度已保存到当前工作区"); }
  function updateStorageStatus() { const node = document.getElementById("storage-status"); if (node) node.textContent = storageStatus(); }
  function persist(context) {
    if (context) touchedReviews.add(context);
    vscode.setState(Object.assign({ storageVersion: persistenceReady ? 1 : savedState.storageVersion }, localPreferences()));
    if (!persistenceReady || closed) return;
    const sequence = ++saveSequence, value = localPreferences(); updateStorageStatus();
    void rpc.request("savePreferences", { sequence: sequence, value: value }).then(function (result) {
      if (closed) return;
      savedSequence = Math.max(savedSequence, sequence);
      if (sequence !== saveSequence) return;
      const hadError = Boolean(persistenceError); persistenceError = "";
      persistenceNote = result && result.pruned ? "本地数据已达容量上限，较旧条目已清理；当前页面内容仍保留。" : "";
      if (hadError) render(); else updateStorageStatus();
    }, function () {
      if (closed || sequence !== saveSequence) return;
      persistenceError = "草稿与查看进度尚未保存到编辑器。当前页面仍保留内容，请重试保存。"; render();
    });
  }
  function persistDraft() {
    if (!draftKey || savedDrafts[draftKey] === draft) return;
    delete savedDrafts[draftKey]; savedDrafts[draftKey] = draft; touchedDrafts.add(draftKey); persist();
  }
  function hydratePreferences(value) {
    if (persistenceReady || !value || !value.state) return;
    const local = localPreferences(), stored = value.found ? value.state : local;
    const mergedDrafts = Object.assign(Object.create(null), stored.drafts || {});
    touchedDrafts.forEach(function (key) { mergedDrafts[key] = local.drafts[key]; });
    const mergedReviews = new Map((stored.reviews || []).map(function (entry) { return [entry.key, entry]; }));
    touchedReviews.forEach(function (key) { mergedReviews.delete(key); const entry = local.reviews.find(function (entry) { return entry.key === key; }); if (entry) mergedReviews.set(key, entry); });
    Object.keys(savedDrafts).forEach(function (key) { delete savedDrafts[key]; }); Object.assign(savedDrafts, mergedDrafts);
    reviews = new GwsReview.Store(Array.from(mergedReviews.values()));
    if (!onboardingTouched) onboardingDismissed = stored.onboardingDismissed === true;
    if (draftKey && !touchedDrafts.has(draftKey) && Object.prototype.hasOwnProperty.call(savedDrafts, draftKey)) draft = savedDrafts[draftKey];
    persistenceReady = true; persist();
  }
  let scroll = 0;
  const symbols = {
    graph: ["M6 5v14", "M18 7v4c0 4-12 1-12 6", "M8.4 5a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 0 1 4.8 0", "M20.4 5a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 0 1 4.8 0", "M8.4 19a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 0 1 4.8 0"],
    branch: ["M6 5v14", "M18 5v4c0 5-12 2-12 8", "M8 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0", "M20 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0", "M8 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0"],
    changes: ["M7 3h8l4 4v14H5V3h2", "M14 3v5h5", "M8 13h8", "M8 17h6"],
    history: ["M3 11a9 9 0 1 1 2 7", "M3 4v7h7", "M12 7v5l3 2"],
    folder: ["M3 6h6l2 2h10v12H3V6"],
    refresh: ["M20 9a8 8 0 0 0-14-3L3 9", "M3 3v6h6", "M4 15a8 8 0 0 0 14 3l3-3", "M21 21v-6h-6"],
    search: ["M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0", "m15 15 6 6"],
    plus: ["M12 5v14", "M5 12h14"], minus: ["M5 12h14"],
    arrow: ["M4 12h16", "m14 6 6 6-6 6"],
    check: ["m5 12 4 4L19 6"],
    copy: ["M8 8h12v13H8V8", "M16 8V3H3v13h5"],
    shield: ["m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3", "m8 12 3 3 5-6"],
    close: ["m6 6 12 12", "M18 6 6 18"],
    external: ["M14 3h7v7", "m21 3-10 10", "M10 3H3v18h18v-7"],
    worktree: ["M12 3v7", "M5 21v-7h14v7", "M12 10v4", "M9 3h6", "M2 21h6", "M16 21h6"],
    team: ["M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6", "M3 21v-3a6 6 0 0 1 12 0v3", "M16 4a3 3 0 0 1 0 6", "M18 13a5 5 0 0 1 3 5v3"],
    download: ["M12 3v12", "m7 10 5 5 5-5", "M4 16v5h16v-5"],
    commit: ["M8 12H2", "M22 12h-6", "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0"],
  };
  function el(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined && content !== null) element.textContent = String(content);
    return element;
  }
  function icon(name, size) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", size || 16); svg.setAttribute("height", size || 16); svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor"); svg.setAttribute("stroke-width", "1.6");
    svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round"); svg.setAttribute("aria-hidden", "true");
    (symbols[name] || symbols.commit).forEach(function (d) { const p = document.createElementNS(svg.namespaceURI, "path"); p.setAttribute("d", d); svg.append(p); });
    return svg;
  }
  function button(label, name, handler, className, disabled) {
    const b = el("button", className || "button"); b.type = "button"; b.title = label; b.setAttribute("aria-label", label);
    if (name) b.append(icon(name, 14)); if (label) b.append(el("span", "", label));
    b.disabled = Boolean(disabled); b.addEventListener("click", handler); return b;
  }
  function iconButton(label, name, handler, disabled) { const b = button("", name, handler, "icon-button", disabled); b.title = label; b.setAttribute("aria-label", label); return b; }
  function empty(title, subtitle, name, compact) { const box = el("div", "empty" + (compact ? " compact" : "")); box.append(icon(name || "graph", compact ? 23 : 32)); if (title) box.append(el("strong", "", title)); box.append(el("div", "", subtitle)); return box; }
  function request(command, args) {
    return rpc.request(command, Object.assign({ repository: snapshot() ? snapshot().root : undefined }, args || {}));
  }
  async function synchronize(bootstrap) {
    if (synchronizing || closed) return;
    if (recoveryTimer) { clearTimeout(recoveryTimer); recoveryTimer = null; }
    synchronizing = true; render();
    try {
      const value = await request(bootstrap || !data ? "bootstrap" : "sync", { waitingFor: recovery && !recovery.external ? recovery.requestId : undefined });
      const waiting = recovery; recovery = null;
      hydratePreferences(value.preferences);
      if (value.state) applyState(value.state);
      if (value.receipt) rpc.accept(value.receipt);
      else if (waiting && !waiting.external && !value.operation) rpc.reject(waiting.requestId, new Error("已重新读取实际状态，但未找到上次操作的结果。请核对历史、暂存区和恢复记录后再继续；操作未自动重试。"));
      if (value.warning) error = value.warning;
      if (value.operation) {
        recovery = waiting || { external: true }; busy = true; busyText = "等待当前操作结束";
      } else if (!waiting || waiting.external) {
        busy = false; if (waiting) toast("前一次操作已结束，已重新读取工作区，请核对结果。");
      }
    } catch (failure) { error = failure.message; if (!recovery) busy = false; }
    finally {
      synchronizing = false; render();
      flushPendingReads();
      if (recovery && !closed) recoveryTimer = setTimeout(function () { void synchronize(); }, 2000);
    }
  }
  function completeCommit(submitted) {
    if (!submitted) return;
    if (draftKey === submitted.key) { if (draft === submitted.message) { draft = ""; submitted.cleared = true; } persistDraft(); }
    else if (savedDrafts[submitted.key] === submitted.message) { savedDrafts[submitted.key] = ""; touchedDrafts.add(submitted.key); persist(); }
  }
  function flushPendingReads() {
    if (busy) return;
    if (pendingViewRequest) { const next = pendingViewRequest; pendingViewRequest = ""; navigate(next); return; }
    if (diagnosticsPending && view === "diagnostics") { diagnosticsPending = false; void action("diagnostics", {}, "检查本地环境"); return; }
    if (!snapshot()) return;
    if (fileRequestPending && fileRequestPending.root === snapshot().root) {
      const next = fileRequestPending; fileRequestPending = null;
      void action("fileHistory", { path: next.path, ref: next.ref, limit: 100 }, "读取文件历史");
    } else if (worktreesPending && view === "worktrees") {
      worktreesPending = false; void action("worktrees", {}, "读取工作树状态");
    }
  }
  function openFileHistory(file, ref) { void action("fileHistory", { path: file, ref: ref || "HEAD", limit: 100 }, "追踪文件历史"); }
  function toast(message) {
    if (!message) return;
    document.querySelectorAll(".toast").forEach(function (node) { node.remove(); });
    const node = el("div", "toast", message); node.setAttribute("role", "status"); document.body.append(node); setTimeout(function () { node.remove(); }, 4200);
  }
  async function action(command, args, label) {
    if (busy) return;
    const sourceRoot = snapshot() && snapshot().root;
    if (command === "commit") pendingCommit = { key: draftKey, message: args.message };
    const submitted = pendingCommit;
    busy = true; busyText = label || "正在操作"; error = ""; render();
    try {
      const value = await request(command, args);
      if (!["selectRepository", "addRepository"].includes(command) && sourceRoot !== (snapshot() && snapshot().root)) return;
      if (value && value.gerritRoot && (!snapshot() || value.gerritRoot !== snapshot().root)) return;
      if (command === "commit" && value && value.hash) completeCommit(submitted);
      if (value && value.selectedHash) { search = ""; authorFilter = ""; relationFilter = "all"; selectedHash = value.selectedHash; detail = null; }
      if (value && value.state) applyState(value.state);
      if (value && Object.prototype.hasOwnProperty.call(value, "snapshot")) applyState(value);
      if (value && value.comparison) comparison = value.comparison;
      if (value && value.preflight) preflight = value.preflight;
      if (value && value.fileHistory) { fileHistory = value.fileHistory; fileHistoryPath = fileHistory.path; fileHistoryRef = fileHistory.ref; }
      if (value && value.worktrees) worktrees = value.worktrees;
      if (value && value.diagnostics) diagnostics = value.diagnostics;
      if (value && value.gerritPage) {
        const query = args && args.query ? args.query : "status:open";
        gerritPage = args && args.offset && gerritPage && query === loadedGerritQuery ? { changes: gerritPage.changes.concat(value.gerritPage.changes.filter(function (item) { return !gerritPage.changes.some(function (existing) { return existing.number === item.number; }); })), more: value.gerritPage.more, next: value.gerritPage.next } : value.gerritPage;
        loadedGerritQuery = query;
      }
      if (value && value.message) toast(value.message);
      if (value && value.nextView) navigate(value.nextView);
      if (value && value.warning) error = value.warning;
      return value;
    } catch (failure) { error = failure.message; }
    finally {
      if (command === "commit") pendingCommit = null;
      if (recovery && !recovery.external) { recovery = null; if (recoveryTimer) clearTimeout(recoveryTimer); recoveryTimer = null; }
      busy = Boolean(recovery); render(); flushPendingReads();
    }
  }
  function snapshot() { return data && data.snapshot; }
  function applyState(value) {
    if (!value || (value.revision && value.revision < appliedRevision)) return;
    if (value.revision) appliedRevision = value.revision;
    const previous = snapshot(); const oldRoot = previous && previous.root;
    const previousConnection = data && data.gerrit;
    data = value;
    const current = snapshot();
    const nextDraftKey = current ? current.root + "\0" + (current.status.branch || current.status.head || "unborn") + "\0" + (current.activeRework ? current.activeRework.id : "") : "";
    if (draftKey !== nextDraftKey) {
      const carry = pendingCommit && !pendingCommit.cleared && pendingCommit.key === draftKey && draft !== pendingCommit.message && previous && current && previous.root === current.root && previous.status.branch === current.status.branch && previous.status.head !== current.status.head && !current.activeRework ? draft : undefined;
      persistDraft(); draftKey = nextDraftKey;
      draft = carry !== undefined ? carry : Object.prototype.hasOwnProperty.call(savedDrafts, draftKey) ? savedDrafts[draftKey] : current && current.activeRework ? current.activeRework.message : "";
      if (carry !== undefined) persistDraft();
    }
    if (!current || current.root !== oldRoot) {
      selectionVersion++; diffVersion++; selectedHash = null; detail = null; diff = null; diffSpec = null; search = ""; authorFilter = ""; relationFilter = "all"; scroll = 0; loadingDetail = false; comparison = null; anchorHash = null; gerritPage = null; gerritQuery = "status:open"; loadedGerritQuery = ""; reviewSelections.clear();
      if (view === "comparison") view = "history";
      preflight = null; preflightTarget = "";
      fileHistory = null; fileHistoryPath = ""; fileHistoryRef = "HEAD"; worktrees = null; worktreesPending = view === "worktrees"; fileRequestPending = null;
    }
    if (value.fileRequest && value.fileRequest.id !== lastFileRequest && current && value.fileRequest.root === current.root) { lastFileRequest = value.fileRequest.id; fileRequestPending = value.fileRequest; }
    if (value.viewRequest && value.viewRequest.id !== lastViewRequest && value.viewRequest.view === "diagnostics") { lastViewRequest = value.viewRequest.id; pendingViewRequest = "diagnostics"; }
    if (preflight && current && (preflight.head !== current.status.head || preflight.branch !== current.status.branch || preflight.dirty !== current.status.files.length || preflight.operation !== current.status.operation || !current.refs.some(function (ref) { return ref.fullName === preflight.target && ref.hash === preflight.targetHash; }))) preflight = null;
    if (!value.gerrit || JSON.stringify(previousConnection) !== JSON.stringify(value.gerrit)) { gerritPage = null; loadedGerritQuery = ""; reviewSelections.clear(); }
    if (current && authorFilter && !current.commits.some(function (commit) { return commit.author === authorFilter; })) authorFilter = "";
    if (current && current.team.comparison.ahead === null) relationFilter = "all";
    render();
    if (current && view === "history" && (!detail || (previous && previous.historyRef !== current.historyRef))) {
      const first = current.commits.find(function (commit) { return commit.hash === selectedHash; }) || current.commits[0]; if (first) { if (!loadingDetail || first.hash !== selectedHash) void selectCommit(first.hash); } else { selectionVersion++; diffVersion++; loadingDetail = false; detail = null; selectedHash = null; diff = null; diffSpec = null; render(); }
    } else if (current && view === "workspace" && diffSpec && ["staged", "working"].includes(diffSpec.scope)) {
      const file = current.status.files.find(function (file) { return file.path === diffSpec.path && (diffSpec.scope === "staged" ? file.staged : file.unstaged); });
      if (file) void selectDiff(diffSpec); else { diff = null; diffSpec = null; render(); }
    }
    flushPendingReads();
  }
  async function selectCommit(hash, preferredFile) {
    const version = ++selectionVersion;
    diffVersion++;
    selectedHash = hash; detail = null; diff = null; diffSpec = null; loadingDetail = true; render();
    try {
      const value = await request("detail", { hash: hash });
      if (version !== selectionVersion) return;
      detail = value; loadingDetail = false; render();
      const file = preferredFile ? value.files.find(function (file) { return file.path === preferredFile; }) : value.files[0];
      if (file) await selectDiff({ scope: "commit", hash: hash, path: file.path });
    } catch (failure) { if (version === selectionVersion) { error = failure.message; loadingDetail = false; render(); } }
  }
  async function selectDiff(spec) {
    const version = ++diffVersion;
    diffSpec = spec; diff = null; render();
    try { const value = await request("diff", spec); if (version !== diffVersion) return; diff = value; render(); }
    catch (failure) { if (version === diffVersion) { diff = { patch: failure.message, title: spec.path, error: true }; render(); } }
  }
  function navigate(next) {
    view = next; diff = null; diffSpec = null; error = ""; diffVersion++; selectionVersion++; loadingDetail = false;
    render();
    if (next === "history") { if (detail && detail.commit.hash === selectedHash && detail.files[0]) void selectDiff({ scope: "commit", hash: detail.commit.hash, path: detail.files[0].path }); else if (snapshot() && snapshot().commits[0]) void selectCommit(selectedHash || snapshot().commits[0].hash); }
    if (next === "comparison" && comparison && comparison.files[0]) void selectDiff({ scope: "range", base: comparison.from.hash, hash: comparison.to.hash, path: comparison.files[0].path });
    if (next === "fileHistory" && fileHistory && fileHistory.entries.length) { const item = fileHistory.entries.find(function (item) { return item.commit.hash === selectedHash; }) || fileHistory.entries[0]; void selectCommit(item.commit.hash, item.path); }
    worktreesPending = next === "worktrees" && !worktrees;
    diagnosticsPending = next === "diagnostics" && !diagnostics;
    flushPendingReads();
  }
  function date(value, full) { const d = new Date(value); return Number.isNaN(d.getTime()) ? value : d.toLocaleString("zh-CN", full ? { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" } : { month: "2-digit", day: "2-digit" }); }

  function sidebar(s) {
    const side = el("aside", "sidebar");
    const brand = el("div", "brand"); const mark = el("div", "brand-mark"); mark.append(icon("graph", 31)); brand.append(mark);
    const name = el("div", "brand-name", "Git Workspace"); name.append(el("small", "", "Studio")); brand.append(name); side.append(brand);
    const group = el("div"); group.append(el("div", "nav-label", "工作空间"));
    const nav = el("nav", "nav"); nav.setAttribute("aria-label", "功能导航");
    [["history", "提交历史", "graph", s ? s.commits.length : 0], ["fileHistory", "文件历史", "history", fileHistory ? fileHistory.entries.length : ""], ["workspace", "工作区更改", "changes", s ? s.status.files.length : 0], ["worktrees", "工作树总览", "worktree", worktrees ? worktrees.total : ""], ["gerrit", "Gerrit 审核", "team", gerritPage ? gerritPage.changes.length : ""], ["preflight", "提交前检查", "shield", preflight ? preflight.total : ""], ["comparison", "节点对比", "changes", comparison ? comparison.files.length : ""], ["recovery", "恢复记录", "history", s ? s.checkpoints.length : 0]].forEach(function (item) {
      const b = el("button", "nav-item" + (view === item[0] ? " active" : "")); b.title = item[1]; b.setAttribute("aria-label", item[1]); if (view === item[0]) b.setAttribute("aria-current", "page");
      b.append(icon(item[2], 17), el("span", "nav-text", item[1]), el("span", "count", item[3])); b.onclick = function () { navigate(item[0]); }; nav.append(b);
    });
    group.append(nav); side.append(group);
    const help = button("帮助与诊断", "shield", function () { navigate("diagnostics"); }, "nav-item help-nav"); if (view === "diagnostics") help.setAttribute("aria-current", "page"); side.append(help);
    const card = el("div", "repo-card"); card.append(el("div", "eyebrow", "当前工作现场"), el("strong", "", s ? s.name : "未选择仓库"));
    const branch = el("div", "branch-name"); branch.append(icon("branch", 13), el("span", "", s ? s.status.branch || "detached HEAD" : "—")); card.append(branch);
    if (s) card.append(el("div", "repo-path", s.root)); side.append(card);
    const local = el("div", "local-note"); local.append(el("i", "dot"), document.createTextNode("本地 Git · 按需获取远端")); side.append(local); return side;
  }

  function topbar(s) {
    const bar = el("header", "topbar"); const crumb = el("div", "breadcrumb"); crumb.append(icon("folder", 16));
    const select = el("select", "repo-select"); select.setAttribute("aria-label", "选择 Git 仓库"); select.disabled = busy;
    if (!data || !data.repositories.length) { select.append(el("option", "", "选择 Git 仓库")); select.disabled = true; }
    else data.repositories.forEach(function (repository) { const option = el("option", "", repository.name); option.value = repository.root; option.selected = s && s.root === repository.root; select.append(option); });
    select.onchange = function () { void action("selectRepository", { root: select.value }, "切换仓库"); };
    crumb.append(select, el("span", "", "/"), el("span", "", "版本工作台")); bar.append(crumb);
    const actions = el("div", "top-actions");
    if (busy) { const indicator = el("span", "busy-label"); indicator.append(el("i", "spinner"), document.createTextNode(busyText)); actions.append(indicator); }
    actions.append(button("打开仓库", "plus", function () { void action("addRepository", {}, "打开仓库"); }, "button subtle", busy), button(recovery ? "核对操作状态" : "本地刷新", "refresh", function () { if (recovery || !data) void synchronize(); else void action("refresh", {}, "读取本地历史"); }, "button", recovery ? synchronizing : busy));
    if (s) actions.append(button("获取团队更新", "download", function () { void action("fetchTeam", {}, "获取团队更新"); }, "button", busy), button("导入 Gerrit 审核", "team", function () { void action("fetchReview", {}, "导入审核提交"); }, "button", busy));
    bar.append(actions); return bar;
  }

  function title(s) {
    const wrapper = el("div", "workspace-title"); const content = el("div"); content.append(el("div", "eyebrow", view === "history" ? "Commit explorer" : view === "workspace" ? "Working directory" : "Workspace checkpoints"));
    content.append(el("h1", "", view === "history" ? "每一次提交，都有迹可循。" : view === "workspace" ? "把这一次修改，变成下一次提交。" : "随时回到熟悉的工作现场。"));
    content.append(el("p", "subtitle", view === "history" ? "浏览分支脉络与代码差异，选择一个起点，继续你的开发。" : view === "workspace" ? "查看修改、选择暂存文件，再提交到当前分支。" : "切换历史版本前留下记录，返回时找回原分支和未完成的修改。")); wrapper.append(content);
    if (view === "gerrit") { content.querySelector(".eyebrow").textContent = "Team reviews"; content.querySelector("h1").textContent = "和团队一起，把改动审清楚。"; content.querySelector("p").textContent = "查询 Gerrit 审核、选择 patch set，查看版本之间的具体变化。"; }
    if (view === "comparison") { content.querySelector(".eyebrow").textContent = "Compare revisions"; content.querySelector("h1").textContent = "把两个版本，放在一起看。"; content.querySelector("p").textContent = "比较任意两个提交的最终文件变化，或检查 Gerrit patch set 之间的改动。"; }
    if (view === "preflight") { content.querySelector(".eyebrow").textContent = "Review preflight"; content.querySelector("h1").textContent = "提交审核前，先核对依赖。"; content.querySelector("p").textContent = "检查当前分支相对目标的提交链、审核标识和基线状态。"; }
    if (view === "fileHistory") { content.querySelector(".eyebrow").textContent = "File history"; content.querySelector("h1").textContent = "沿着文件，追踪每一次修改。"; content.querySelector("p").textContent = "从文件追溯提交，跟随 Git 识别的重命名，并查看当时的逐行变更。"; }
    if (view === "worktrees") { content.querySelector(".eyebrow").textContent = "Git worktrees"; content.querySelector("h1").textContent = "把并行工作，放在一起看。"; content.querySelector("p").textContent = "核对各工作树的分支、未提交文件和冲突，在新窗口继续对应的任务。"; }
    if (view === "diagnostics") { content.querySelector(".eyebrow").textContent = "Getting started"; content.querySelector("h1").textContent = "从这里，开始你的提交工作。"; content.querySelector("p").textContent = "查看使用步骤、检查本地环境，并准备反馈所需的信息。"; }
    if (s) { const good = !s.status.files.length && !s.status.operation; const pill = el("div", "status-pill" + (good ? " good" : "")); pill.append(el("i", "dot"), document.createTextNode(s.status.operation ? "正在 " + s.status.operation : good ? "工作区干净" : s.status.files.length + " 个文件有修改")); wrapper.append(pill); }
    return wrapper;
  }

  function commitSvg(row, width) {
    const ns = "http://www.w3.org/2000/svg"; const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", Math.min(width, 205)); svg.setAttribute("height", "60"); svg.setAttribute("viewBox", "0 0 " + width + " 60"); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("class", "commit-graph"); svg.setAttribute("aria-hidden", "true");
    function segment(d, color) { const p = document.createElementNS(ns, "path"); p.setAttribute("d", d); p.setAttribute("fill", "none"); p.setAttribute("stroke", "var(--g" + color + ")"); p.setAttribute("stroke-width", "1.6"); p.setAttribute("opacity", ".75"); svg.append(p); }
    const x = function (lane) { return 19 + lane * 18; };
    if (row.incoming) segment("M" + x(row.lane) + " 0V30", row.lane % 6);
    row.edges.forEach(function (edge) {
      const from = x(edge.from), to = x(edge.to);
      segment(edge.kind === "through" ? "M" + from + " 0C" + from + " 30 " + to + " 30 " + to + " 60" : "M" + from + " 30C" + from + " 45 " + to + " 45 " + to + " 60", edge.color);
    });
    const dot = document.createElementNS(ns, "circle"); dot.setAttribute("cx", x(row.lane)); dot.setAttribute("cy", "30"); dot.setAttribute("r", row.merge ? "5" : "4"); dot.setAttribute("fill", "var(--bg)"); dot.setAttribute("stroke", "var(--g" + row.lane % 6 + ")"); dot.setAttribute("stroke-width", row.merge ? "2.4" : "2"); svg.append(dot); return svg;
  }

  function historyRows(container, s) {
    container.replaceChildren();
    const query = search.toLocaleLowerCase();
    const comparison = s.team.comparison; const local = new Set(comparison.localOnly), other = new Set(comparison.otherOnly);
    const commits = s.commits.filter(function (commit) {
      return (!authorFilter || commit.author === authorFilter) && (relationFilter === "all" || (relationFilter === "local" ? local : other).has(commit.hash)) && (!query || (commit.subject + " " + commit.author + " " + commit.hash + " " + commit.refs.join(" ")).toLocaleLowerCase().includes(query));
    });
    const visible = new Set(commits.map(function (commit) { return commit.hash; }));
    const filtered = Boolean(query || authorFilter || relationFilter !== "all");
    const graph = GwsGraph.buildGraph(filtered ? commits.map(function (commit) { return Object.assign({}, commit, { parents: commit.parents.filter(function (hash) { return visible.has(hash); }) }); }) : commits); const width = graph.width;
    if (!commits.length) { container.append(empty(s.commits.length ? "没有匹配的提交" : "从第一次提交开始", s.commits.length ? "调整作者、分支差异或搜索条件；可加载更多历史或扩大分支范围。" : "前往工作区，暂存文件并填写说明，即可创建首次提交。", "commit")); return; }
    commits.forEach(function (commit, index) {
      const row = el("button", "commit-row" + (commit.hash === selectedHash ? " selected" : "")); row.title = commit.subject + "\n" + commit.hash; row.setAttribute("aria-label", commit.subject + " " + commit.hash.slice(0, 8));
      row.id = "commit-" + commit.hash;
      row.onkeydown = function (event) { if (!event.altKey && !event.ctrlKey && !event.metaKey && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) { event.preventDefault(); const targetIndex = event.key === "Home" ? 0 : event.key === "End" ? commits.length - 1 : index + (event.key === "ArrowDown" ? 1 : -1); const next = commits[targetIndex]; if (next) { void selectCommit(next.hash); const target = document.getElementById("commit-" + next.hash); if (target) { target.focus(); target.scrollIntoView({ block: "nearest" }); } } } };
      row.append(commitSvg(Object.assign({}, graph.rows[index], { merge: commit.parents.length > 1 }), width)); row.setAttribute("aria-pressed", String(commit.hash === selectedHash));
      const content = el("div", "commit-info"); content.append(el("div", "commit-subject", commit.subject || "（无提交说明）"));
      const meta = el("div", "commit-meta"); meta.append(el("code", "", commit.hash.slice(0, 7)), el("span", "commit-author", commit.author));
      if (commit.hash === s.status.head) meta.append(el("span", "ref-chip head", "当前工作区"));
      if (local.has(commit.hash) || other.has(commit.hash)) { const badge = el("span", "ref-chip " + (local.has(commit.hash) ? "local-only" : "other-only"), local.has(commit.hash) ? "当前独有" : "对比独有"); badge.title = "相对 " + comparison.ref + " 的拓扑差异，不表示 Gerrit 审核状态"; meta.append(badge); }
      if (commit.refs[0]) { const ref = commit.refs[0].replace("HEAD -> ", ""); const chip = el("span", "ref-chip" + (commit.refs[0].includes("HEAD") ? " head" : ""), ref); chip.title = commit.refs.join(", "); meta.append(chip); }
      meta.append(el("span", "commit-date", date(commit.date))); content.append(meta); row.append(content); row.onclick = function () { void selectCommit(commit.hash); }; container.append(row);
    });
  }

  function refLabel(ref) { return (ref.kind === "tag" ? "标签 · " : ref.kind === "remote" ? "远程 · " : ref.kind === "review" ? "Gerrit 审核 · " : "分支 · ") + ref.name; }

  function renderTeam(main, s) {
    const team = s.team, comparison = team.comparison;
    const card = el("section", "team-card"); card.setAttribute("aria-label", "团队提交与分支对比");
    const heading = el("div", "team-heading"); const label = el("strong"); label.append(icon("team", 15), document.createTextNode("团队提交"));
    const fetched = el("span", "team-fetch-time", team.lastFetch ? "本插件上次获取 · " + team.lastFetch.remote + " · " + date(team.lastFetch.at, true) : "尚未通过本插件获取远端更新"); heading.append(label, fetched); card.append(heading);
    const controls = el("div", "team-controls"); const compare = el("label", "compare-label", "对比目标");
    const select = el("select", "ref-select comparison-select"); select.setAttribute("aria-label", "对比目标分支"); select.disabled = busy;
    const automatic = el("option", "", team.upstream ? "自动 · 上游 " + team.upstream.replace(/^refs\/remotes\//, "") : "自动 · 当前分支未设置上游"); automatic.value = ""; automatic.selected = !s.comparisonRef; select.append(automatic);
    s.refs.forEach(function (ref) { const option = el("option", "", refLabel(ref)); option.value = ref.fullName; option.selected = s.comparisonRef === ref.fullName; select.append(option); });
    select.onchange = function () { relationFilter = "all"; void action("comparisonRef", { ref: select.value }, "比较分支差异"); }; compare.append(select); controls.append(compare);
    [["local", "当前分支独有", comparison.ahead], ["other", "对比分支独有", comparison.behind]].forEach(function (item) {
      const b = button(item[1] + " · " + (item[2] === null ? "—" : item[2]), null, function () { relationFilter = relationFilter === item[0] ? "all" : item[0]; scroll = 0; render(); }, "button comparison-count " + item[0] + (relationFilter === item[0] ? " active" : ""), busy || item[2] === null);
      b.setAttribute("aria-pressed", String(relationFilter === item[0])); b.title = "筛选已加载历史中" + item[1] + "的提交"; controls.append(b);
    });
    if (relationFilter !== "all") controls.append(button("显示全部关系", null, function () { relationFilter = "all"; render(); }, "button small", busy));
    card.append(controls, el("div", "team-note", !team.remotes.length ? "先配置团队仓库 remote，即可获取同事已推送的提交。也可先对比本地分支。" : "共享分支：获取团队更新后可见。待审提交：导入指定 Gerrit patch set 后可见。分支差异不表示上传或审核状态。"));
    if (!comparison.ref) card.append(el("div", "team-note", "请选择对比目标；没有上游时不会自动猜测团队的目标分支。"));
    if (comparison.limited) card.append(el("div", "team-note", "差异计数为完整结果；每侧仅标记最多 3000 条提交，请缩小对比范围。"));
    main.append(card);
  }

  function renderHistory(main, s) {
    renderTeam(main, s);
    const toolbar = el("div", "toolbar"); const searchBox = el("label", "search"); searchBox.append(icon("search", 14));
    const input = el("input"); input.id = "history-search"; input.type = "search"; input.placeholder = "搜索提交、作者或编号…"; input.value = search; input.setAttribute("aria-label", "搜索已加载的提交");
    input.oninput = function () { search = input.value; render(); };
    searchBox.append(input); toolbar.append(searchBox);
    const select = el("select", "ref-select"); select.setAttribute("aria-label", "历史分支范围"); select.disabled = busy;
    [["all", "所有分支、标签与审核"], ["HEAD", "当前分支 / HEAD"]].concat(s.refs.map(function (ref) { return [ref.fullName, refLabel(ref)]; })).forEach(function (pair) { const option = el("option", "", pair[1]); option.value = pair[0]; option.selected = s.historyRef === pair[0]; select.append(option); });
    select.onchange = function () { scroll = 0; void action("historyRef", { ref: select.value }, "加载分支"); }; toolbar.append(select);
    const author = el("select", "ref-select author-select"); author.setAttribute("aria-label", "筛选提交作者"); author.disabled = busy;
    const everyone = el("option", "", "全部作者（已加载）"); everyone.value = ""; author.append(everyone);
    Array.from(new Set(s.commits.map(function (commit) { return commit.author; }))).sort(function (a, b) { return a.localeCompare(b); }).forEach(function (name) { const option = el("option", "", name); option.value = name; author.append(option); });
    author.value = authorFilter; author.onchange = function () { authorFilter = author.value; scroll = 0; render(); }; toolbar.append(author, el("span", "toolbar-hint", s.commits.length + " 条已加载 · 搜索和筛选限已加载历史")); main.append(toolbar);
    const split = el("div", "split"); const history = el("section", "history-pane"); const heading = el("div", "section-heading"); heading.append(el("span", "", "提交关系图 · 点选节点查看变更"), el("span", "", "↑ ↓ 切换提交")); history.append(heading);
    if (search || authorFilter || relationFilter !== "all") history.append(el("div", "comparison-note", "筛选视图只连接直接可见的父子节点；清除筛选可查看完整脉络。"));
    const list = el("div", "commit-list"); list.id = "commit-list"; historyRows(list, s); list.addEventListener("scroll", function () { scroll = list.scrollTop; }); history.append(list);
    if (s.hasMore && s.limit < data.maxLimit) history.append(button("加载更多历史提交", null, function () { void action("loadMore", {}, "加载更多历史"); }, "load-more", busy));
    else history.append(el("div", "section-heading", s.hasMore ? "已达 3000 条，请用分支筛选缩小范围" : "已加载此范围内的全部提交"));
    split.append(history, commitDetail()); main.append(split);
  }

  function reviewProgress(files, spec) {
    const context = GwsReview.key(snapshot().root, spec), count = reviews.count(context, files);
    const bar = el("div", "review-progress"); bar.setAttribute("aria-label", "本地查看进度");
    bar.append(el("span", "", "已查看 " + count + " / " + files.length + " 个文件"), button("重置查看进度", "refresh", function () { reviews.clear(context); persist(context); render(); }, "button small", !count));
    bar.append(el("div", "helper", "仅保存在本编辑器的本地查看标记，不代表 Gerrit 评分或审核通过。")); return bar;
  }

  function reviewedFileRow(file, spec) {
    const context = GwsReview.key(snapshot().root, spec), viewed = reviews.has(context, file.path);
    const row = el("div", "file-row review-file" + (viewed ? " viewed" : "") + (diffSpec && diffSpec.scope === spec.scope && diffSpec.hash === spec.hash && diffSpec.base === spec.base && diffSpec.path === file.path ? " selected" : ""));
    row.title = file.originalPath ? file.originalPath + " → " + file.path : file.path;
    const checkbox = el("input", "checkbox"); checkbox.type = "checkbox"; checkbox.id = "viewed-" + spec.hash + "-" + encodeURIComponent(file.path); checkbox.checked = viewed; checkbox.setAttribute("aria-label", "已查看 " + file.path);
    checkbox.onchange = function () { reviews.set(context, file.path, checkbox.checked); persist(context); render(); };
    const name = el("button", "file-name mono", file.path); name.title = row.title; name.onclick = function () { void selectDiff(Object.assign({}, spec, { path: file.path })); };
    row.append(checkbox, el("span", "file-status " + file.status, file.status), name);
    if (file.additions === null) row.append(el("span", "tag", "二进制"));
    else if (file.additions !== undefined) { const counts = el("span", "change-stats"); counts.append(el("span", "additions", "+" + file.additions), el("span", "deletions", "−" + (file.deletions || 0))); row.append(counts); }
    row.append(iconButton("查看文件历史 " + file.path, "history", function () { openFileHistory(file.path, spec.hash); }, busy)); return row;
  }

  function renderFileHistory(main, s) {
    const card = el("section", "team-card"); const form = el("form", "file-history-form");
    const input = el("input"); input.id = "file-history-path"; input.type = "text"; input.maxLength = 4096; input.placeholder = "仓库相对路径，例如 src/app.ts"; input.value = fileHistoryPath; input.setAttribute("aria-label", "文件历史路径"); input.disabled = busy;
    const select = el("select", "ref-select"); select.setAttribute("aria-label", "文件历史起始版本"); select.disabled = busy;
    const choices = [["HEAD", "当前分支 / HEAD"]].concat(s.refs.map(function (ref) { return [ref.fullName, refLabel(ref)]; }));
    if (!choices.some(function (pair) { return pair[0] === fileHistoryRef; })) choices.push([fileHistoryRef, "固定提交 · " + fileHistoryRef.slice(0, 12)]);
    choices.forEach(function (pair) { const option = el("option", "", pair[1]); option.value = pair[0]; select.append(option); }); select.value = fileHistoryRef;
    const submit = button("读取文件历史", "history", function () { openFileHistory(fileHistoryPath, fileHistoryRef); }, "button primary", busy || !fileHistoryPath);
    input.oninput = function () { fileHistoryPath = input.value; submit.disabled = busy || !fileHistoryPath; }; select.onchange = function () { fileHistoryRef = select.value; };
    form.onsubmit = function (event) { event.preventDefault(); if (!busy && fileHistoryPath) openFileHistory(fileHistoryPath, fileHistoryRef); }; form.append(input, select, submit);
    card.append(form, el("div", "helper", "也可在编辑器或资源管理器右键“查看文件历史”。历史只追踪一个路径，按 Git 的重命名识别结果回溯；未提交内容不在记录中。")); main.append(card);
    if (!fileHistory) { main.append(empty("选择要追踪的文件", "输入仓库相对路径，或在提交文件列表点击历史图标。", "history")); return; }
    const split = el("div", "split"); const listPane = el("section", "history-pane");
    listPane.append(el("div", "section-heading", fileHistory.path + " · " + fileHistory.entries.length + " 条 · 起点 " + (fileHistory.startHash ? fileHistory.startHash.slice(0, 12) : "尚无提交")));
    const list = el("div", "file-history-list");
    if (!fileHistory.entries.length) list.append(empty("没有找到文件提交记录", "确认路径和起始版本；文件可能尚未提交，或不在此版本的历史中。", "history"));
    fileHistory.entries.forEach(function (item, index) {
      const row = el("button", "file-history-row" + (selectedHash === item.commit.hash ? " selected" : "")); row.id = "file-commit-" + item.commit.hash; row.setAttribute("aria-pressed", String(selectedHash === item.commit.hash)); row.setAttribute("aria-label", item.commit.subject + " " + item.path);
      row.append(el("span", "file-status " + item.status, item.status), el("strong", "", item.commit.subject), el("span", "review-meta", item.commit.hash.slice(0, 8) + " · " + item.commit.author + " · " + date(item.commit.date)), el("code", "history-path", item.originalPath ? item.originalPath + " → " + item.path : item.path));
      row.onclick = function () { void selectCommit(item.commit.hash, item.path); };
      row.onkeydown = function (event) { if (event.key === "ArrowDown" || event.key === "ArrowUp") { const next = fileHistory.entries[index + (event.key === "ArrowDown" ? 1 : -1)]; if (next) { event.preventDefault(); void selectCommit(next.commit.hash, next.path); const target = document.getElementById("file-commit-" + next.commit.hash); if (target) { target.focus(); target.scrollIntoView({ block: "nearest" }); } } } }; list.append(row);
    });
    listPane.append(list);
    if (fileHistory.hasMore && fileHistory.limit < 500) listPane.append(button("加载更多文件历史", null, function () { void action("fileHistory", { path: fileHistory.path, ref: fileHistory.startHash, limit: Math.min(500, fileHistory.limit + 100) }, "加载更多文件历史"); }, "load-more", busy));
    else listPane.append(el("div", "section-heading", fileHistory.hasMore ? "已达 500 条，请选择较早的起始提交" : "已加载此起点可追踪的全部记录"));
    split.append(listPane, commitDetail()); main.append(split);
  }

  function renderWorktrees(main) {
    const card = el("section", "team-card"); const heading = el("div", "team-heading");
    heading.append(el("strong", "", "当前仓库的工作树"), button("刷新工作树", "refresh", function () { void action("worktrees", {}, "读取各工作树状态"); }, "button", busy));
    card.append(heading, el("div", "helper", worktrees ? "读取于 " + date(worktrees.checkedAt, true) + " · 共 " + worktrees.total + " 个工作树。状态为读取时快照；新窗口沿用编辑器的工作区信任流程。" : "读取当前仓库登记的主目录和独立工作树。")); main.append(card);
    if (!worktrees) { main.append(empty("正在读取工作树", "读取分支、未提交文件和冲突状态…", "worktree")); return; }
    if (worktrees.limited) main.append(el("div", "banner note", "仅显示前 50 个工作树；可使用 Git 查看完整列表。"));
    const list = el("div", "review-list");
    worktrees.items.forEach(function (item) {
      const entry = el("article", "review-card worktree-card"); const top = el("div", "team-heading");
      top.append(el("strong", "", item.branch ? item.branch.replace(/^refs\/heads\//, "") : item.bare ? "裸仓库" : "detached HEAD"));
      if (item.current) top.append(el("span", "tag success", "当前工作树")); entry.append(top, el("code", "worktree-path", item.path));
      const status = item.error ? "读取失败：" + item.error : item.prunable ? "目录已失效：" + item.prunable : item.bare ? "裸仓库没有工作区" : item.files === 0 ? "工作区干净" : item.files + " 个文件有修改 · " + item.staged + " 个已暂存 · " + item.conflicts + " 个冲突";
      entry.append(el("div", item.conflicts || item.error || item.prunable ? "preflight-warning" : "helper", status));
      const actions = el("div", "actions"); if (item.head) actions.append(el("code", "review-meta", item.head.slice(0, 12)));
      if (item.locked) actions.append(el("span", "tag warning", "已锁定 · " + item.locked));
      actions.append(button("在新窗口打开工作树", "external", function () { void action("openWorktree", { path: item.path }, "打开工作树"); }, "button small", busy || item.current || item.bare || Boolean(item.prunable || item.error)));
      entry.append(actions); list.append(entry);
    }); main.append(list);
  }

  function commitDetail() {
    const pane = el("section", "detail-pane");
    if (loadingDetail) { pane.append(empty("正在读取提交", "加载修改文件与差异…", "commit")); return pane; }
    if (!detail) { pane.append(empty("选择一个提交", "在左侧选择提交，查看修改并从该版本继续开发。", "graph")); return pane; }
    const summary = el("div", "detail-summary"); const hashLine = el("div", "hash-line");
    hashLine.append(icon("commit", 15), el("code", "", detail.commit.hash.slice(0, 12)), iconButton("复制完整提交编号", "copy", function () { void action("copyHash", { hash: detail.commit.hash }); }), el("span", "tag", detail.commit.parents.length > 1 ? "合并提交" : "提交详情"));
    summary.append(hashLine, el("h2", "detail-title", detail.commit.subject));
    const byline = el("div", "detail-byline"); byline.append(el("span", "", detail.commit.author), el("span", "", date(detail.commit.date, true))); summary.append(byline);
    const rest = detail.body.slice(detail.commit.subject.length).trim(); if (rest) summary.append(el("div", "detail-body", rest));
    const actions = el("div", "actions");
    const s = snapshot(); const transition = el("div", "node-transition");
    transition.append(el("span", "", "当前工作区"), el("code", "", s && s.status.head ? s.status.head.slice(0, 8) : "无提交"), icon("arrow", 13), el("span", "", "所选节点"), el("code", "", detail.commit.hash.slice(0, 8)));
    summary.append(transition);
    actions.append(button("重新编辑此提交", "changes", function () { void action("rework", { hash: detail.commit.hash }, "将提交放回暂存区"); }, "button primary", busy || detail.commit.parents.length !== 1 || !detail.files.length), button("回到此节点并修改", "history", function () { void action("continue", { hash: detail.commit.hash }, "回到所选节点"); }, "button", busy), button("独立工作树", "worktree", function () { void action("worktree", { hash: detail.commit.hash }, "创建独立工作树"); }, "button", busy));
    summary.append(actions, el("div", "helper", "重新编辑：将本次提交变更放回暂存区，适合 Gerrit 修改重提。回到节点：打开该版本后继续新增提交。")); pane.append(summary);
    const compareActions = el("div", "node-compare-actions");
    compareActions.append(button(anchorHash === detail.commit.hash ? "已设为对比起点" : "设为对比起点", "commit", function () { anchorHash = detail.commit.hash; render(); toast("已选择起点，再选另一个提交进行比较"); }, "button small", busy));
    if (anchorHash) { compareActions.append(el("code", "", anchorHash.slice(0, 8)), button("比较这两个节点", "changes", function () { void action("compare", { from: anchorHash, to: detail.commit.hash }, "比较节点"); }, "button small", busy || anchorHash === detail.commit.hash)); }
    detail.commit.parents.forEach(function (hash) { compareActions.append(button("父提交 " + hash.slice(0, 8), "commit", function () { void selectCommit(hash); }, "button small", busy)); });
    summary.append(compareActions);
    const heading = el("div", "section-heading"); const totals = el("span", "change-stats");
    totals.append(el("span", "additions", "+" + detail.files.reduce(function (sum, file) { return sum + (file.additions || 0); }, 0)), el("span", "deletions", "−" + detail.files.reduce(function (sum, file) { return sum + (file.deletions || 0); }, 0)));
    heading.append(el("span", "", "本次提交变更 · " + detail.files.length + " 个文件"), totals); pane.append(heading);
    pane.append(el("div", "comparison-note", detail.base ? "对比基准：" + (detail.commit.parents.length > 1 ? "第一父提交 " : "上一提交 ") + detail.base.slice(0, 8) + " → " + detail.commit.hash.slice(0, 8) : "首次提交：显示全部新增内容"));
    pane.append(reviewProgress(detail.files, { scope: "commit", hash: detail.commit.hash }));
    const files = el("div", "file-list");
    if (!detail.files.length) files.append(empty("", "此提交没有相对第一父提交的文件变化。", "changes", true));
    detail.files.forEach(function (file) { files.append(reviewedFileRow(file, { scope: "commit", hash: detail.commit.hash })); });
    pane.append(files); appendDiff(pane); return pane;
  }

  function appendDiff(pane) {
    const heading = el("div", "diff-heading"); heading.append(el("span", "mono", diffSpec ? diffSpec.path : "差异预览"));
    if (diffSpec) heading.append(button("编辑器对比", "external", function () { void action("nativeDiff", diffSpec, "打开差异编辑器"); }, "button small", busy)); pane.append(heading);
    if (!diffSpec) { pane.append(empty("", "选择文件查看差异。", "changes", true)); return; }
    if (!diff) { pane.append(empty("", "正在读取文件差异…", "changes", true)); return; }
    const pre = el("pre", "diff"); pre.setAttribute("aria-label", "文件差异");
    const lines = diff.patch.split("\n"); const max = 2200;
    lines.slice(0, max).forEach(function (line) {
      const type = line.startsWith("@@") || line.startsWith("diff --git") ? " hunk" : line.startsWith("+") && !line.startsWith("+++") ? " plus" : line.startsWith("-") && !line.startsWith("---") ? " minus" : "";
      pre.append(el("span", "diff-line" + type, line || " "));
    });
    if (lines.length > max) pre.append(el("span", "diff-line hunk", "预览显示前 2200 行，使用“编辑器对比”查看完整文件。")); pane.append(pre);
  }

  function changesSection(s, staged) {
    const files = s.status.files.filter(function (file) { return staged ? file.staged : file.unstaged; });
    const wrapper = el("section"); const heading = el("div", "section-heading"); heading.append(el("span", "", (staged ? "已暂存" : "未暂存") + " · " + files.length));
    heading.append(button(staged ? "全部取消暂存" : "全部暂存", staged ? "minus" : "plus", function () { void action(staged ? "unstage" : "stage", { paths: files.map(function (file) { return file.path; }) }, staged ? "取消暂存" : "暂存文件"); }, "button small", busy || !files.length)); wrapper.append(heading);
    const list = el("div", "file-list");
    if (!files.length) list.append(empty("", staged ? "暂存后的文件会出现在这里。" : "没有未暂存的修改。", "check", true));
    files.forEach(function (file) {
      const scope = staged ? "staged" : "working"; const row = el("div", "file-row" + (diffSpec && diffSpec.path === file.path && diffSpec.scope === scope ? " selected" : ""));
      const status = file.conflict ? "C" : staged ? file.index : file.index === "?" ? "U" : file.worktree;
      row.append(el("span", "file-status " + status, status));
      const name = el("button", "file-name mono", file.path); name.title = file.path; name.onclick = function () { void selectDiff({ scope: scope, path: file.path }); }; row.append(name);
      row.append(iconButton("查看文件历史 " + file.path, "history", function () { openFileHistory(file.originalPath || file.path, "HEAD"); }, busy));
      row.append(iconButton(staged ? "取消暂存 " + file.path : "暂存 " + file.path, staged ? "minus" : "plus", function () { void action(staged ? "unstage" : "stage", { paths: [file.path] }, staged ? "取消暂存" : "暂存文件"); }, busy)); list.append(row);
    });
    wrapper.append(list); return wrapper;
  }

  function renderWorkspace(main, s) {
    if (s.activeRework) {
      const review = s.activeRework; const notice = el("div", "banner note");
      const content = el("span", "", "正在重新编辑 " + review.sourceHash.slice(0, 8) + " · 基线 " + review.baseHash.slice(0, 8) + "\n" + (review.mode === "same-change" ? "继续原 Gerrit 审核：保留 " + review.originalChangeId + "。若已 abandon，推送前先在 Gerrit Restore Change。" : "新建 Gerrit 审核：原审核标识已从草稿移除；请使用仓库 commit-msg hook 生成新标识。") + "\n原提交的变更已在暂存区。修改文件后，还需再次暂存才能纳入新提交。");
      notice.append(icon("changes", 18), content); main.append(notice);
    }
    if (s.status.operation || s.status.files.some(function (file) { return file.conflict; })) {
      const notice = el("div", "banner note"); notice.append(icon("history", 16), el("span", "", "仓库存在进行中的操作或文件冲突。请先在编辑器的源代码管理中完成处理，再进行历史切换或提交。")); main.append(notice);
    }
    const split = el("div", "split"); const changes = el("div", "changes-pane"); changes.append(changesSection(s, false), changesSection(s, true));
    const form = el("form", "commit-form"); const label = el("label", "", "提交说明"); label.htmlFor = "commit-message"; const area = el("textarea"); area.id = "commit-message"; area.placeholder = "简要说明这次修改的内容与原因…"; area.maxLength = 20000; area.value = draft;
    const stagedCount = s.status.files.filter(function (file) { return file.staged; }).length;
    const canCommit = stagedCount > 0 && Boolean(s.status.branch) && !s.status.operation && !s.status.files.some(function (file) { return file.conflict; });
    const controls = el("div", "actions"); controls.append(el("span", "", stagedCount + " 个文件 → " + (s.status.branch || "请先创建分支")));
    const submit = button("提交更改", "check", function (event) { event.preventDefault(); if (draft.trim()) void action("commit", { message: draft }, "提交更改"); }, "button primary", busy || !canCommit || !draft.trim());
    area.oninput = function () { draft = area.value; persistDraft(); submit.disabled = busy || !canCommit || !draft.trim(); };
    area.onkeydown = function (event) { if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !submit.disabled) { event.preventDefault(); submit.click(); } };
    form.onsubmit = function (event) { event.preventDefault(); }; controls.append(submit); form.append(label, area, controls, el("div", "helper", "仅提交已暂存内容。Ctrl / ⌘ + Enter 快速提交。")); changes.append(form);
    const preview = el("section", "detail-pane"); const heading = el("div", "section-heading"); heading.append(el("span", "", "更改预览"), el("span", "", diffSpec && diffSpec.scope === "staged" ? "HEAD → 暂存区" : "暂存区 → 工作区")); preview.append(heading); appendDiff(preview); split.append(changes, preview); main.append(split);
  }

  function renderComparison(main) {
    if (!comparison) { main.append(empty("选择两个提交进行比较", "在提交详情中先设置起点，再选择另一个节点并点击“比较这两个节点”。Gerrit 审核中也可直接比较两个 patch set。", "changes")); return; }
    const card = el("div", "team-card"); const route = el("div", "comparison-route");
    route.append(el("code", "", comparison.from.hash.slice(0, 12)), el("span", "", comparison.from.subject), icon("arrow", 16), el("code", "", comparison.to.hash.slice(0, 12)), el("span", "", comparison.to.subject));
    card.append(route, el("div", "helper", "方向：起点 → 目标。显示最终文件内容的差异，包含两个节点之间的基线变化。"), button("交换对比方向", "refresh", function () { void action("compare", { from: comparison.to.hash, to: comparison.from.hash }, "交换比较方向"); }, "button small", busy)); main.append(card);
    const split = el("div", "split"); const left = el("section", "changes-pane"); left.append(el("div", "section-heading", "节点间变更 · " + comparison.files.length + " 个文件"));
    const spec = { scope: "range", base: comparison.from.hash, hash: comparison.to.hash }; left.append(reviewProgress(comparison.files, spec));
    if (!comparison.files.length) left.append(empty("文件内容一致", "这两个节点之间没有文件差异。提交说明和作者仍可能不同。", "check"));
    comparison.files.forEach(function (file) { left.append(reviewedFileRow(file, spec)); });
    const right = el("section", "detail-pane"); appendDiff(right); split.append(left, right); main.append(split);
  }

  function renderGerrit(main) {
    const connection = data.gerrit; const controls = el("section", "team-card");
    const heading = el("div", "team-heading"); heading.append(el("strong", "", connection ? connection.project : "连接团队 Gerrit"), button(connection ? "修改 Gerrit 连接" : "配置 Gerrit 连接", "team", function () { void action("gerritConfigure", {}, "配置 Gerrit 连接"); }, "button", busy)); controls.append(heading);
    if (!connection) { controls.append(el("div", "helper", "填写服务器 HTTPS 地址与项目名即可读取公开审核。私有项目可使用 HTTP 用户名和密码，密码保存在编辑器 SecretStorage 中。连接按本地仓库分别保存。")); main.append(controls); return; }
    controls.append(el("div", "connection-line", connection.url + " · " + (connection.username ? connection.username : "匿名读取")));
    const form = el("form", "gerrit-query"); const input = el("input"); input.id = "gerrit-query"; input.type = "search"; input.maxLength = 1000; input.value = gerritQuery; input.placeholder = "status:open owner:self"; input.setAttribute("aria-label", "Gerrit 审核查询"); input.disabled = busy; input.oninput = function () { gerritQuery = input.value; };
    function query() { void action("gerritList", { query: gerritQuery, offset: 0 }, "查询 Gerrit 审核"); }
    form.onsubmit = function (event) { event.preventDefault(); if (!busy) query(); }; form.append(input, button("查询审核", "search", query, "button primary", busy)); controls.append(form);
    const presets = el("div", "actions");
    [["团队待审", "status:open"], ["我的提交", "status:open owner:self"], ["待我审核", "status:open reviewer:self -owner:self"], ["已 Abandon", "status:abandoned"], ["已合入", "status:merged"]].forEach(function (item) { presets.append(button(item[0], null, function () { gerritQuery = item[1]; query(); }, "button small", busy || (!connection.username && item[1].includes("self")))); });
    presets.append(button("断开此连接", null, function () { gerritPage = null; void action("gerritDisconnect", {}, "断开连接"); }, "button small", busy)); controls.append(presets, el("div", "helper", "查询只读取所配置项目；点击查询时获取服务器当前状态。导入使用仓库已有 remote 和 Git 认证。")); main.append(controls);
    if (!gerritPage) { main.append(empty("查询团队审核", "可使用上方快捷筛选，或填写 Gerrit 查询条件。", "team")); return; }
    if (!gerritPage.changes.length) { main.append(empty("没有匹配的审核", "调整查询条件，或确认当前账号具有项目读取权限。", "search")); return; }
    const list = el("div", "review-list"); const statuses = { NEW: "审核中", MERGED: "已合入", ABANDONED: "已 Abandon" };
    gerritPage.changes.forEach(function (change) {
      const chosen = reviewSelections.get(change.number) || { patchSet: (change.revisions.find(function (revision) { return revision.hash === change.currentRevision; }) || change.revisions[0] || {}).number, base: (change.revisions[1] || change.revisions[0] || {}).number };
      reviewSelections.set(change.number, chosen);
      const card = el("article", "review-card"); const top = el("div", "team-heading");
      const subject = el("strong", "review-subject", "#" + change.number + " · " + change.subject); top.append(subject, el("span", "tag " + (change.status === "MERGED" ? "success" : ""), statuses[change.status] || change.status)); card.append(top);
      card.append(el("div", "review-meta", change.owner + " · " + change.branch + " · " + change.updated));
      const labels = el("div", "actions review-labels"); change.labels.forEach(function (label) { labels.append(el("span", "tag", label.name + " " + label.value)); }); card.append(labels);
      const actions = el("div", "actions"); const select = el("select", "ref-select"); select.setAttribute("aria-label", "审核 " + change.number + " 的 patch set"); select.disabled = busy;
      change.revisions.forEach(function (revision) { const option = el("option", "", "Patch set " + revision.number + " · " + revision.hash.slice(0, 8)); option.value = revision.number; option.selected = revision.number === chosen.patchSet; select.append(option); });
      const base = el("select", "ref-select"); base.setAttribute("aria-label", "审核 " + change.number + " 的对比起点"); base.disabled = busy;
      change.revisions.forEach(function (revision) { const option = el("option", "", "起点 · Patch set " + revision.number); option.value = revision.number; option.selected = revision.number === chosen.base; base.append(option); });
      function remember() { chosen.patchSet = Number(select.value); chosen.base = Number(base.value); }
      select.onchange = base.onchange = remember;
      actions.append(select, button("导入此版本", "download", function () { void action("gerritImport", { number: change.number, patchSet: Number(select.value) }, "导入审核版本"); }, "button", busy || !change.revisions.length));
      if (change.revisions.length > 1) { const compare = button("比较 Patch sets", "changes", function () { void action("gerritCompare", { number: change.number, fromPatchSet: Number(base.value), patchSet: Number(select.value) }, "导入并比较审核版本"); }, "button", busy || select.value === base.value); select.onchange = base.onchange = function () { remember(); compare.disabled = busy || select.value === base.value; }; actions.append(base, compare); }
      actions.append(button("在 Gerrit 打开", "external", function () { void action("gerritOpen", { number: change.number }, "打开审核"); }, "button subtle", busy)); card.append(actions); list.append(card);
    }); main.append(list);
    if (gerritPage.more) main.append(button("加载更多审核", null, function () { void action("gerritList", { query: loadedGerritQuery, offset: gerritPage.next }, "加载更多审核"); }, "button review-more", busy));
  }

  function renderPreflight(main, s) {
    const refs = s.refs.filter(function (ref) { return ref.kind === "branch" || ref.kind === "remote"; });
    if (!refs.some(function (ref) { return ref.fullName === preflightTarget; })) { const candidate = s.comparisonRef || s.team.upstream || ""; preflightTarget = refs.some(function (ref) { return ref.fullName === candidate; }) ? candidate : ""; }
    const card = el("section", "team-card"); const controls = el("div", "actions");
    const select = el("select", "ref-select"); select.setAttribute("aria-label", "提交检查的目标分支"); select.disabled = busy;
    const prompt = el("option", "", "选择 Gerrit 目标分支"); prompt.value = ""; select.append(prompt);
    refs.forEach(function (ref) { const option = el("option", "", refLabel(ref)); option.value = ref.fullName; select.append(option); }); select.value = preflightTarget;
    select.onchange = function () { preflightTarget = select.value; preflight = null; render(); };
    controls.append(select, button("检查当前提交链", "shield", function () { void action("preflight", { target: preflightTarget }, "检查提交链与审核标识"); }, "button primary", busy || !preflightTarget || !s.status.head));
    card.append(controls, el("div", "helper", "使用本地已有目标引用；需要最新基线时先获取团队更新。结果只用于核对，不会推送或修改 Gerrit。分支独有提交也可能已上传待审。")); main.append(card);
    if (!preflight) { main.append(empty("先选目标，再检查提交链", "检查覆盖目标分支中不存在、但当前 HEAD 可达的提交。", "shield")); return; }
    const report = el("section", "team-card");
    report.append(el("strong", "", (preflight.branch || "detached HEAD") + " → " + preflight.target.replace(/^refs\/(heads|remotes)\//, "")), el("p", "helper", "当前独有 " + preflight.total + " 个提交 · 目标独有 " + preflight.behind + " 个提交 · " + preflight.dirty + " 个文件未提交"));
    if (!preflight.mergeBases.length) report.append(el("p", "preflight-warning", "两端没有可见的共同祖先。请核对仓库、目标分支及浅克隆历史。"));
    else if (preflight.mergeBases.length > 1) report.append(el("p", "preflight-warning", "存在多个共同基线，请检查交叉合并和依赖关系。"));
    if (preflight.behind) report.append(el("p", "preflight-warning", "目标分支有当前分支未包含的提交，请核对基线是否符合团队要求。"));
    if (preflight.operation || !preflight.branch) report.append(el("p", "preflight-warning", preflight.operation ? "先完成进行中的 " + preflight.operation + " 操作。" : "当前处于 detached HEAD，请先创建分支。"));
    if (preflight.dirty) report.append(el("p", "helper", "未提交内容不在本次提交链检查中。完成修改和本地提交后，请重新检查。"));
    if (preflight.limited) report.append(el("p", "preflight-warning", "仅检查最近 200 个独有提交，以下不代表完整依赖链；重复审核标识只在该范围内检查。"));
    if (!preflight.total) report.append(el("p", "helper", "当前分支没有目标分支以外的提交。"));
    else if (!preflight.limited && !preflight.commits.some(function (item) { return item.issues.length; })) report.append(el("p", "helper", "已检查的提交均有唯一审核标识。服务端权限、审核状态和项目提交策略仍以 Gerrit 为准。"));
    main.append(report);
    const list = el("div", "review-list"); preflight.commits.forEach(function (item, index) {
      const row = el("article", "review-card"); row.append(button((index + 1) + " · " + item.commit.subject, "commit", function () { selectedHash = item.commit.hash; detail = null; navigate("history"); }, "button preflight-commit", busy), el("code", "review-meta", item.commit.hash.slice(0, 12)), el("div", "helper", item.changeIds.join(" · ") || "没有审核标识"));
      item.issues.forEach(function (issue) { row.append(el("p", "preflight-warning", issue)); }); list.append(row);
    }); main.append(list);
  }

  function renderRecovery(main, s) {
    const intro = el("div", "recovery-intro"); intro.append(icon("shield", 20), el("div", "", "每次在当前目录切换历史版本，都会记录原提交和分支。有修改时，会连同未跟踪文件保存到 Git stash。返回后仍保留备份；当前分支上的新提交也会保留。被 Git 忽略的文件不进入现场备份。")); main.append(intro);
    const list = el("div", "recovery-list");
    const labels = { preparing: "操作曾中断", ready: "现场已保存", switched: "已切换", applying: "恢复曾中断 · 请检查", restored: "已返回", conflict: "需处理冲突", failed: "需检查" };
    if (!s.checkpoints.length) list.append(empty("还没有恢复记录", "从提交历史选择一个版本，在当前目录继续开发时，这里会自动留下记录。", "history"));
    s.checkpoints.forEach(function (checkpoint) {
      const card = el("article", "recovery-card"); const top = el("div", "recovery-top");
      top.append(el("strong", "", checkpoint.kind === "return" ? "返回前的工作现场" : checkpoint.kind === "rework" ? "Gerrit 提交重新编辑" : "从历史提交开始开发"), el("span", "tag " + (["switched", "restored", "ready"].includes(checkpoint.state) ? "success" : "warning"), labels[checkpoint.state] || checkpoint.state)); card.append(top);
      const route = el("div", "recovery-route"); route.append(icon("branch", 14), el("span", "", checkpoint.originalBranch || "detached HEAD"), el("code", "", checkpoint.originalHead.slice(0, 8)), icon("arrow", 14), el("span", "", checkpoint.newBranch || "历史版本"), el("code", "", checkpoint.targetHash.slice(0, 8))); card.append(route);
      const meta = el("div", "recovery-meta"); meta.append(el("span", "", date(checkpoint.createdAt, true)), el("span", "", checkpoint.stashHash ? "包含未提交修改备份" : "仅分支与提交位置"));
      const allowed = !["restored", "applying"].includes(checkpoint.state) && (checkpoint.state !== "conflict" || checkpoint.kind === "rework");
      meta.append(button("返回原工作现场", "history", function () { void action("restore", { id: checkpoint.id }, "恢复工作现场"); }, "button small", busy || !allowed)); card.append(meta);
      if (checkpoint.error) card.append(el("p", "recovery-error", checkpoint.error));
      const details = el("details"); details.append(el("summary", "", "查看原始备份与手动恢复方法"));
      let commands = "# 先确认当前修改已保存，再创建备份分支\ngit switch -c recover/" + checkpoint.id + " " + checkpoint.originalHead;
      if (checkpoint.stashHash) commands += "\n\n# 恢复原有暂存、未暂存和未跟踪文件\ngit stash apply --index " + checkpoint.stashHash;
      details.append(el("pre", "", commands), el("div", "", "备份引用：refs/git-workspace-studio/" + checkpoint.id + "/head")); card.append(details); list.append(card);
    });
    main.append(list);
  }

  function renderDiagnostics(main) {
    const intro = el("section", "team-card getting-started"); intro.append(el("h2", "", "第一次使用"));
    const steps = el("ol");
    ["打开 Git 仓库，点选提交查看文件和逐行差异。", "从历史节点继续开发：创建新分支或独立 worktree。", "Gerrit 重新提交：选择“重新编辑此提交”，确认审核方式和基线，修改后重新暂存、提交。", "上传前运行“提交前检查”，核对依赖链和审核标识；上传仍使用团队原有流程。"].forEach(function (text) { steps.append(el("li", "", text)); });
    intro.append(steps, button("打开使用引导", "history", function () { void request("showGuide").catch(function (failure) { toast(failure.message); }); }, "button", busy)); main.append(intro);
    const heading = el("div", "toolbar"); heading.append(el("h2", "", "本地环境诊断"), button("重新检查环境", "refresh", function () { void action("diagnostics", {}, "检查本地环境"); }, "button", busy), button("复制诊断摘要", "copy", function () { void action("copyDiagnostics", {}, "生成诊断摘要"); }, "button", busy || !diagnostics)); main.append(heading);
    if (!diagnostics) { main.append(empty("正在检查本地环境", "只读取配置，不执行 hook 或访问远端。", "shield")); return; }
    const list = el("div", "review-list diagnostics-list"); list.setAttribute("aria-label", "环境诊断结果");
    diagnostics.checks.forEach(function (check) {
      const card = el("article", "review-card diagnostic-check"); const line = el("div", "team-heading");
      line.append(el("h3", "", check.label), el("span", "tag " + (check.status === "warning" ? "warning" : check.status === "ok" ? "success" : ""), check.status === "warning" ? "需处理" : check.status === "ok" ? "就绪" : "信息"));
      card.append(line, el("div", "", check.value)); if (check.hint) card.append(el("p", "helper", check.hint)); list.append(card);
    }); main.append(list);
    const note = el("p", "team-card helper", "诊断摘要不包含仓库路径、姓名、邮箱、服务器地址和凭据。复制后仍可在提交反馈前检查内容。草稿和查看进度只在当前 VS Code 工作区保存；远程窗口保存在对应远端环境。检查时间：" + date(diagnostics.checkedAt, true)); main.append(note);
  }

  function focusKey(node) {
    if (!node || !app.contains(node)) return null;
    return node.id ? "id:" + node.id : node.tagName + ":" + (node.getAttribute("aria-label") || node.title || node.textContent);
  }

  function render() {
    const active = document.activeElement;
    const focusedKey = focusKey(active);
    if (focusedKey) {
      const peers = Array.from(app.querySelectorAll("button,input,textarea,select,summary,a[href]")).filter(function (node) { return focusKey(node) === focusedKey; });
      focusMemory = { key: focusedKey, index: peers.indexOf(active), selection: active.tagName === "INPUT" || active.tagName === "TEXTAREA" ? [active.selectionStart, active.selectionEnd] : null };
    }
    const previousList = document.getElementById("commit-list"); if (previousList) scroll = previousList.scrollTop;
    const s = snapshot(); const shell = el("div", "shell"); shell.setAttribute("aria-busy", String(busy)); shell.append(sidebar(s));
    const main = el("main", "main"); main.append(topbar(s), title(s));
    if (recovery) { const notice = el("div", "banner note"); notice.setAttribute("role", "status"); notice.append(el("span", "", "正在核对上一次操作的结果。若编辑器有确认框或 Git 钩子仍在运行，请先完成它。其他操作会在核对结束后恢复。")); main.append(notice); }
    if (error) { const banner = el("div", "banner"); banner.setAttribute("role", "alert"); banner.append(el("span", "", error), iconButton("关闭提示", "close", function () { error = ""; render(); })); main.append(banner); }
    if (persistenceError) { const banner = el("div", "banner"); banner.setAttribute("role", "alert"); banner.append(el("span", "", persistenceError), button("重试保存", "refresh", function () { persist(); }, "button")); main.append(banner); }
    if (data && persistenceReady && !onboardingDismissed && view !== "diagnostics") {
      const welcome = el("section", "banner note welcome"); welcome.setAttribute("aria-label", "首次使用提示");
      welcome.append(el("span", "", "第一次使用？先看历史节点、重新编辑和恢复工作现场的操作步骤。"), button("查看使用步骤", "history", function () { navigate("diagnostics"); }, "button small"), iconButton("不再显示使用提示", "close", function () { onboardingDismissed = true; onboardingTouched = true; persist(); render(); })); main.append(welcome);
    }
    if (!data) main.append(empty("连接本地仓库", "正在读取 Git 状态与提交历史…", "folder"));
    else if (view === "diagnostics") renderDiagnostics(main);
    else if (!s) { const box = empty("打开你的第一个 Git 仓库", "在编辑器打开仓库文件夹，或选择本地目录。", "folder"); box.append(button("选择仓库目录", "plus", function () { void action("addRepository", {}, "打开仓库"); }, "button primary", busy)); main.append(box); }
    else if (view === "history") renderHistory(main, s);
    else if (view === "fileHistory") renderFileHistory(main, s);
    else if (view === "worktrees") renderWorktrees(main);
    else if (view === "workspace") renderWorkspace(main, s);
    else if (view === "comparison") renderComparison(main);
    else if (view === "gerrit") renderGerrit(main);
    else if (view === "preflight") renderPreflight(main, s);
    else renderRecovery(main, s);
    const footer = el("footer", "footer"); const left = el("span"); left.append(icon("shield", 12), document.createTextNode("历史开发使用新分支 · 工作现场保留可恢复备份"));
    const storage = el("span", "storage-status", storageStatus()); storage.id = "storage-status"; storage.setAttribute("role", "status");
    footer.append(left, storage, el("span", "", "Git Workspace Studio  /  " + (data && data.version ? data.version : "0.6.0"))); main.append(footer); shell.append(main); app.replaceChildren(shell);
    const currentList = document.getElementById("commit-list"); if (currentList) currentList.scrollTop = scroll;
    if (focusMemory) {
      const candidates = Array.from(app.querySelectorAll("button,input,textarea,select,summary,a[href]")).filter(function (node) { return focusKey(node) === focusMemory.key; });
      const replacement = candidates[focusMemory.index];
      if (replacement) { replacement.focus({ preventScroll: true }); const selection = focusMemory.selection; if (selection && selection[0] !== null && typeof replacement.setSelectionRange === "function") replacement.setSelectionRange(selection[0], selection[1]); }
    }
  }

  window.addEventListener("message", function (event) {
    const message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.clientId !== rpc.clientId) return;
    if (message.type === "response") rpc.accept(message);
    else if (message.type === "state") applyState(message.value);
    else if (message.type === "error") { error = message.message; render(); }
  });
  window.addEventListener("pagehide", function () { closed = true; if (recoveryTimer) clearTimeout(recoveryTimer); rpc.dispose(); });
  app.addEventListener("pointerdown", function (event) { if (!event.target.closest("button,input,textarea,select,summary,a[href]")) focusMemory = null; });
  render();
  void synchronize(true);
})();
