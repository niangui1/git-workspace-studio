const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("@playwright/test");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
execFileSync(process.execPath, [path.join(root, "scripts/make-preview.cjs")], { cwd: root, windowsHide: true });
let browser;
function launch() { const channel = process.env.PLAYWRIGHT_CHANNEL ?? (process.platform === "win32" ? "msedge" : ""); return chromium.launch({ headless: true, ...(channel && channel !== "chromium" ? { channel } : {}) }); }
after(async () => { if (browser) await browser.close(); });

test("webview preview supports search, commit selection, staging, submitting and recovery", async () => {
  browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => route.request().url().startsWith("file:") ? route.continue() : route.abort());
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href);
  await page.getByRole("button", { name: "回到此节点并修改", exact: true }).waitFor();
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  assert.equal(await page.locator(".commit-row").count(), 15);
  await page.screenshot({ path: path.join(root, "test-results/history.png"), fullPage: true });
  const input = page.getByRole("searchbox", { name: "搜索已加载的提交" });
  await input.fill("独立工作树"); assert.equal(await page.locator(".commit-row").count(), 1);
  assert.equal(await input.evaluate(element => document.activeElement === element), true);
  await page.locator(".commit-row").click(); await page.locator(".detail-title").filter({ hasText: "独立工作树" }).waitFor();
  await input.fill("");
  await page.getByRole("button", { name: "重新编辑此提交", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".commit-form .actions span")?.textContent.startsWith("3 个文件"));
  await page.getByText("新建 Gerrit 审核：原审核标识已从草稿移除", { exact: false }).waitFor();
  assert.match(await page.getByLabel("提交说明", { exact: true }).inputValue(), /独立工作树/);
  assert.doesNotMatch(await page.getByLabel("提交说明", { exact: true }).inputValue(), /Change-Id:/);
  await page.getByRole("button", { name: "全部取消暂存", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".commit-form .actions span")?.textContent.startsWith("0 个文件"));
  await page.getByRole("button", { name: "全部暂存", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".commit-form .actions span")?.textContent.startsWith("3 个文件"));
  await page.getByLabel("提交说明", { exact: true }).fill("test: preview commit");
  await page.screenshot({ path: path.join(root, "test-results/workspace.png"), fullPage: true });
  await page.getByRole("button", { name: "提交更改", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".commit-form textarea")?.value === "");
  await page.getByRole("button", { name: "恢复记录", exact: true }).click();
  await page.getByRole("button", { name: "返回原工作现场", exact: true }).click();
  await page.locator(".recovery-card .tag").filter({ hasText: "已返回" }).waitFor();
  await page.screenshot({ path: path.join(root, "test-results/recovery.png"), fullPage: true });
  assert.deepEqual(errors, []);
  await page.setViewportSize({ width: 760, height: 950 });
  await page.getByRole("button", { name: "提交历史", exact: true }).click();
  await page.screenshot({ path: path.join(root, "test-results/narrow.png"), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
});

test("team view fetches, filters authors, compares branches and selects imported Gerrit patch sets", async () => {
  if (!browser) browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 }, deviceScaleFactor: 1 });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => route.request().url().startsWith("file:") ? route.continue() : route.abort());
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href);
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  await page.getByRole("button", { name: "获取团队更新", exact: true }).click();
  await page.getByText("feat: 同事新增团队协作说明", { exact: true }).waitFor();
  assert.equal(await page.locator(".commit-row").count(), 16);
  await page.getByLabel("筛选提交作者", { exact: true }).selectOption("Workspace Team");
  assert.equal(await page.locator(".commit-row").count(), 6);
  await page.getByRole("button", { name: "对比分支独有 · 1", exact: true }).click();
  assert.equal(await page.locator(".commit-row").count(), 1);
  await page.locator(".commit-row").click();
  await page.locator(".detail-title").filter({ hasText: "同事新增团队协作说明" }).waitFor();
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  await page.screenshot({ path: path.join(root, "test-results/team.png"), fullPage: true });
  await page.getByRole("button", { name: "显示全部关系", exact: true }).click();
  await page.getByLabel("筛选提交作者", { exact: true }).selectOption("");
  await page.getByLabel("对比目标分支", { exact: true }).selectOption("refs/heads/main");
  await page.waitForFunction(() => document.querySelector(".comparison-select")?.value === "refs/heads/main" && document.querySelector(".shell")?.getAttribute("aria-busy") === "false");
  await page.getByRole("button", { name: "对比分支独有 · 0", exact: true }).waitFor();
  await page.getByRole("button", { name: "导入 Gerrit 审核", exact: true }).click();
  await page.locator(".detail-title").filter({ hasText: "同事待审的 Gerrit patch set" }).waitFor();
  assert.equal(await page.getByLabel("历史分支范围", { exact: true }).inputValue(), "refs/git-workspace-reviews/origin/12345/2");
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await page.setViewportSize({ width: 420, height: 950 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.close();
});

test("node comparison supports keyboard selection, reverse diffs and preflight dependency inspection", async () => {
  if (!browser) browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href);
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  const anchor = await page.locator(".commit-row.selected").getAttribute("id");
  await page.getByRole("button", { name: "设为对比起点", exact: true }).click();
  await page.locator(".commit-row.selected").focus(); await page.keyboard.press("ArrowDown");
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  const target = await page.locator(".commit-row.selected").getAttribute("id");
  assert.notEqual(target, anchor);
  assert.equal(await page.evaluate(() => document.activeElement.id), target);
  await page.getByRole("button", { name: "比较这两个节点", exact: true }).click();
  await page.locator(".comparison-route").waitFor();
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  assert.deepEqual(await page.locator(".comparison-route code").allTextContents(), [anchor.slice(7, 19), target.slice(7, 19)]);
  await page.getByRole("button", { name: "交换对比方向", exact: true }).click();
  await page.waitForFunction(hash => document.querySelector(".comparison-route code")?.textContent === hash, target.slice(7, 19));
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  await page.screenshot({ path: path.join(root, "test-results/comparison.png"), fullPage: true });
  await page.getByRole("button", { name: "提交前检查", exact: true }).click();
  await page.getByRole("button", { name: "检查当前提交链", exact: true }).click();
  await page.getByText("缺少有效 Gerrit 审核标识", { exact: true }).waitFor();
  assert.equal(await page.getByText("此检查范围内多个提交复用同一审核标识", { exact: true }).count(), 2);
  await page.screenshot({ path: path.join(root, "test-results/preflight.png"), fullPage: true });
  await page.locator(".preflight-commit").first().click();
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  assert.deepEqual(errors, []); await page.close();
});

test("Gerrit panel keeps pagination queries separate, compares selected versions and clears reconfigured data", async () => {
  if (!browser) browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => route.request().url().startsWith("file:") ? route.continue() : route.abort());
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href);
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Gerrit 审核", exact: true }).click();
  await page.getByRole("button", { name: "配置 Gerrit 连接", exact: true }).click();
  await page.getByRole("button", { name: "团队待审", exact: true }).click();
  await page.locator(".review-card").nth(1).waitFor();
  assert.equal(await page.locator(".review-card").count(), 2);
  await page.getByLabel("Gerrit 审核查询", { exact: true }).fill("status:abandoned");
  await page.getByRole("button", { name: "加载更多审核", exact: true }).click();
  await page.locator(".review-card").nth(2).waitFor();
  const listRequests = await page.evaluate(() => window.__gwsPreviewRequests.filter(request => request.command === "gerritList"));
  assert.equal(listRequests.at(-1).query, "status:open"); assert.equal(listRequests.at(-1).offset, 2);
  await page.getByRole("button", { name: "查询审核", exact: true }).click();
  await page.getByText("已 Abandon", { exact: true }).last().waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".review-card").length === 1);
  await page.getByRole("button", { name: "团队待审", exact: true }).click();
  await page.getByLabel("审核 12345 的 patch set", { exact: true }).selectOption("2");
  await page.getByLabel("审核 12345 的对比起点", { exact: true }).selectOption("1");
  await page.setViewportSize({ width: 420, height: 950 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: path.join(root, "test-results/gerrit.png"), fullPage: true });
  await page.locator(".review-card").first().getByRole("button", { name: "比较 Patch sets", exact: true }).click();
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  const compareRequest = await page.evaluate(() => window.__gwsPreviewRequests.filter(request => request.command === "gerritCompare").at(-1));
  assert.equal(compareRequest.patchSet, 2); assert.equal(compareRequest.fromPatchSet, 1);
  await page.getByRole("button", { name: "Gerrit 审核", exact: true }).click();
  assert.equal(await page.getByLabel("审核 12345 的 patch set", { exact: true }).inputValue(), "2");
  await page.locator(".review-card").first().getByRole("button", { name: "导入此版本", exact: true }).click();
  await page.locator(".detail-title").filter({ hasText: "同事待审的 Gerrit patch set" }).waitFor();
  assert.equal(await page.getByLabel("历史分支范围", { exact: true }).inputValue(), "refs/git-workspace-reviews/origin/12345/2");
  await page.getByRole("button", { name: "Gerrit 审核", exact: true }).click();
  await page.getByRole("button", { name: "修改 Gerrit 连接", exact: true }).click();
  await page.getByText("team/another-project", { exact: true }).waitFor();
  assert.equal(await page.locator(".review-card").count(), 0);
  await page.getByRole("button", { name: "断开此连接", exact: true }).click();
  await page.getByRole("button", { name: "配置 Gerrit 连接", exact: true }).waitFor();
  assert.deepEqual(errors, []); await page.close();
});

test("commit preserves text typed while submitting across ordinary and rework draft contexts", async () => {
  if (!browser) browser = await launch();
  for (const scenario of ["ordinary", "rework", "state-before-reply"]) {
    const page = await browser.newPage(); const errors = []; page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(before => { window.__gwsPreviewDelays = { commit: 800 }; window.__gwsPreviewStateBeforeReply = before; }, scenario === "state-before-reply");
    await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href);
    await page.getByLabel("文件差异", { exact: true }).waitFor();
    await page.getByRole("button", { name: scenario === "ordinary" ? "工作区更改" : "重新编辑此提交", exact: true }).click();
    const area = page.getByLabel("提交说明", { exact: true });
    await area.fill("test: submitted message"); await page.getByRole("button", { name: "提交更改", exact: true }).click();
    await area.fill("下一次提交的草稿 \n继续编辑");
    await page.waitForFunction(() => document.querySelector(".shell")?.getAttribute("aria-busy") === "false");
    assert.equal(await area.inputValue(), "下一次提交的草稿 \n继续编辑", scenario);
    const drafts = await page.evaluate(() => window.__gwsPreviewSaved.drafts);
    assert.ok(Object.values(drafts).includes("下一次提交的草稿 \n继续编辑")); assert.deepEqual(errors, []); await page.close();
  }
});

test("successful rework commit clears only its submitted draft and preserves another saved context", async () => {
  if (!browser) browser = await launch();
  const page = await browser.newPage();
  await page.addInitScript(() => { window.__gwsPreviewSaved = { drafts: { ["D:\\projects\\demo-repository\0review/retry\0"]: "已有的分支草稿" } }; });
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href);
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  await page.getByRole("button", { name: "重新编辑此提交", exact: true }).click();
  const area = page.getByLabel("提交说明", { exact: true }); await area.fill("test: rework submission");
  await page.getByRole("button", { name: "提交更改", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".shell")?.getAttribute("aria-busy") === "false");
  assert.equal(await area.inputValue(), "已有的分支草稿");
  const drafts = await page.evaluate(() => window.__gwsPreviewSaved.drafts);
  assert.equal(drafts["D:\\projects\\demo-repository\0review/retry\0preview-rework"], ""); await page.close();
});

test("lost replies and slow operations reconcile their original result without repeating the mutation", async () => {
  if (!browser) browser = await launch();
  for (const lost of [true, false]) {
    const page = await browser.newPage(); const errors = []; page.on("pageerror", error => errors.push(error.message));
    await page.clock.install();
    await page.addInitScript(drop => { window.__gwsPreviewDropResponses = drop ? ["commit"] : []; window.__gwsPreviewDelays = { commit: drop ? 80 : 60000 }; }, lost);
    await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href);
    await page.getByLabel("文件差异", { exact: true }).waitFor(); await page.getByRole("button", { name: "工作区更改", exact: true }).click();
    const area = page.getByLabel("提交说明", { exact: true }); await area.fill("test: exactly once");
    await page.getByRole("button", { name: "提交更改", exact: true }).click();
    await page.evaluate(() => { const request = window.__gwsPreviewRequests.find(item => item.command === "commit"); window.postMessage({ type: "response", clientId: "stale-client-123", requestId: request.requestId, value: { hash: "wrong-session" } }, "*"); });
    assert.equal(await page.locator(".shell").getAttribute("aria-busy"), "true");
    await page.clock.runFor(150); await page.clock.fastForward(31000); await page.clock.runFor(250);
    if (!lost) {
      await page.getByRole("button", { name: "核对操作状态", exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "全部暂存", exact: true }).isDisabled(), true);
      await area.fill("慢提交期间的新草稿"); await page.clock.fastForward(31000); await page.clock.runFor(250);
    }
    await page.waitForFunction(() => document.querySelector(".shell")?.getAttribute("aria-busy") === "false");
    assert.equal(await area.inputValue(), lost ? "" : "慢提交期间的新草稿");
    assert.equal(await page.evaluate(() => window.__gwsPreviewRequests.filter(item => item.command === "commit").length), 1);
    assert.equal(await page.getByRole("button", { name: "本地刷新", exact: true }).isEnabled(), true);
    assert.deepEqual(errors, []); await page.close();
  }
});

test("a timed out detail read leaves a visible retry path", async () => {
  if (!browser) browser = await launch();
  const page = await browser.newPage(); await page.clock.install();
  await page.addInitScript(() => { window.__gwsPreviewDropResponses = ["detail"]; });
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href);
  await page.waitForFunction(() => window.__gwsPreviewRequests.some(item => item.command === "detail"));
  await page.clock.fastForward(31000); await page.clock.runFor(100);
  await page.getByRole("alert").filter({ hasText: "读取请求长时间未返回" }).waitFor();
  await page.evaluate(() => { window.__gwsPreviewDropResponses = []; });
  await page.getByRole("button", { name: "本地刷新", exact: true }).click(); await page.clock.runFor(300);
  await page.getByLabel("文件差异", { exact: true }).waitFor(); await page.close();
});

test("retrying a failed initial connection performs a fresh session handshake", async () => {
  if (!browser) browser = await launch();
  const page = await browser.newPage(); await page.clock.install();
  await page.addInitScript(() => { window.__gwsPreviewDropResponses = ["bootstrap"]; });
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href);
  await page.clock.fastForward(31000); await page.clock.runFor(100);
  await page.getByRole("alert").filter({ hasText: "读取请求长时间未返回" }).waitFor();
  await page.evaluate(() => { window.__gwsPreviewDropResponses = []; });
  await page.getByRole("button", { name: "本地刷新", exact: true }).click(); await page.clock.runFor(300);
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__gwsPreviewRequests.filter(item => item.command === "bootstrap").length), 2);
  await page.close();
});

test("file history opens from a changed file, follows rename paths and selects that file's diff", async () => {
  if (!browser) browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await page.getByLabel("文件差异", { exact: true }).waitFor();
  const file = "src/components/history-panel.ts";
  await page.getByRole("button", { name: "查看文件历史 " + file, exact: true }).click();
  await page.locator(".file-history-row").nth(3).waitFor();
  assert.equal(await page.getByLabel("文件历史路径", { exact: true }).inputValue(), file);
  assert.match(await page.locator(".file-history-row").nth(1).innerText(), /src\/legacy\/history-panel.ts →/);
  await page.getByLabel("文件差异", { exact: true }).waitFor();
  const requests = await page.evaluate(() => window.__gwsPreviewRequests); assert.equal(requests.filter(item => item.command === "fileHistory").at(-1).path, file);
  assert.equal(requests.filter(item => item.command === "diff").at(-1).path, file);
  await page.getByLabel("文件历史路径", { exact: true }).fill("another-file.ts"); await page.getByRole("button", { name: "读取文件历史", exact: true }).click();
  await page.waitForFunction(() => window.__gwsPreviewRequests.filter(item => item.command === "fileHistory").at(-1)?.path === "another-file.ts");
  await page.waitForFunction(() => document.querySelector(".shell")?.getAttribute("aria-busy") === "false");
  await page.setViewportSize({ width: 420, height: 950 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []); await page.screenshot({ path: path.join(root, "test-results/file-history.png"), fullPage: true }); await page.close();
});

test("viewed markers persist separately for commits and exact comparison directions without erasing drafts", async () => {
  if (!browser) browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await page.getByLabel("文件差异", { exact: true }).waitFor();
  const viewed = page.getByRole("checkbox", { name: "已查看 src/components/history-panel.ts", exact: true });
  await viewed.check(); assert.match(await page.getByLabel("本地查看进度", { exact: true }).innerText(), /已查看 1 \/ 3/);
  await page.getByRole("button", { name: "工作区更改", exact: true }).click(); await page.getByLabel("提交说明", { exact: true }).fill("留给下次提交的说明");
  await page.getByRole("button", { name: "提交历史", exact: true }).click(); await page.getByLabel("文件差异", { exact: true }).waitFor(); assert.equal(await viewed.isChecked(), true);
  await page.getByRole("button", { name: "设为对比起点", exact: true }).click(); await page.locator(".commit-row.selected").focus(); await page.keyboard.press("ArrowDown"); await page.getByLabel("文件差异", { exact: true }).waitFor();
  assert.equal(await viewed.isChecked(), false); await page.getByRole("button", { name: "比较这两个节点", exact: true }).click(); await page.locator(".comparison-route").waitFor();
  assert.equal(await viewed.isChecked(), false); await viewed.check();
  await page.getByRole("button", { name: "交换对比方向", exact: true }).click(); await page.waitForFunction(() => document.querySelector(".shell")?.getAttribute("aria-busy") === "false"); assert.equal(await viewed.isChecked(), false);
  await page.getByRole("button", { name: "交换对比方向", exact: true }).click(); await page.waitForFunction(() => document.querySelector(".shell")?.getAttribute("aria-busy") === "false"); assert.equal(await viewed.isChecked(), true);
  const saved = await page.evaluate(() => window.__gwsPreviewSaved); assert.ok(saved.reviews.length >= 2); assert.ok(Object.values(saved.drafts).includes("留给下次提交的说明"));
  await page.screenshot({ path: path.join(root, "test-results/viewed-progress.png"), fullPage: true });
  const restored = await browser.newPage(); await restored.addInitScript(value => { window.__gwsPreviewSaved = value; }, saved); await restored.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await restored.getByLabel("文件差异", { exact: true }).waitFor();
  assert.equal(await restored.getByRole("checkbox", { name: "已查看 src/components/history-panel.ts", exact: true }).isChecked(), true);
  await restored.getByRole("button", { name: "重置查看进度", exact: true }).click(); assert.equal(await restored.getByRole("checkbox", { name: "已查看 src/components/history-panel.ts", exact: true }).isChecked(), false);
  assert.deepEqual(errors, []); await restored.close(); await page.close();
});

test("worktree overview displays per-directory state, locks and missing paths, and opens only usable linked trees", async () => {
  if (!browser) browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => { window.__gwsPreviewDelays = { refresh: 800 }; });
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await page.getByLabel("文件差异", { exact: true }).waitFor();
  await page.getByRole("button", { name: "本地刷新", exact: true }).click();
  await page.getByRole("button", { name: "工作树总览", exact: true }).click(); await page.locator(".worktree-card").nth(2).waitFor();
  assert.match(await page.locator(".worktree-card").nth(1).innerText(), /2 个文件有修改 · 1 个已暂存/); assert.match(await page.locator(".worktree-card").nth(1).innerText(), /已锁定/);
  const open = page.getByRole("button", { name: "在新窗口打开工作树", exact: true }); assert.equal(await open.nth(0).isDisabled(), true); assert.equal(await open.nth(2).isDisabled(), true); assert.equal(await open.nth(1).isEnabled(), true);
  await open.nth(1).click(); await page.waitForFunction(() => window.__gwsPreviewRequests.some(item => item.command === "openWorktree"));
  assert.equal(await page.evaluate(() => window.__gwsPreviewRequests.find(item => item.command === "openWorktree").path), "D:/projects/demo-review");
  await page.screenshot({ path: path.join(root, "test-results/worktrees.png"), fullPage: true }); await page.setViewportSize({ width: 420, height: 950 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []); await page.close();
});

test("host preferences migrate legacy state and survive a fresh panel without stale Webview data resurrecting cleared progress", async () => {
  if (!browser) browser = await launch();
  const key = "D:\\projects\\demo-repository\0work/history-panel\0";
  const page = await browser.newPage();
  await page.addInitScript(key => { window.__gwsPreviewSaved = { drafts: { [key]: "legacy draft" } }; }, key);
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await page.getByLabel("文件差异", { exact: true }).waitFor();
  await page.getByRole("checkbox", { name: "已查看 src/components/history-panel.ts", exact: true }).check();
  await page.getByRole("button", { name: "工作区更改", exact: true }).click(); assert.equal(await page.getByLabel("提交说明", { exact: true }).inputValue(), "legacy draft");
  await page.getByLabel("提交说明", { exact: true }).fill("persisted in the host");
  await page.waitForFunction(() => document.getElementById("storage-status")?.textContent.includes("已保存到当前工作区"));
  const host = await page.evaluate(() => window.__gwsPreviewHostSaved), stale = await page.evaluate(() => window.__gwsPreviewSaved); await page.close();
  const restored = await browser.newPage();
  await restored.addInitScript(({ host, stale, key }) => { window.__gwsPreviewHostSaved = host; window.__gwsPreviewSaved = { ...stale, drafts: { [key]: "obsolete local draft" } }; }, { host, stale, key });
  await restored.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await restored.getByLabel("文件差异", { exact: true }).waitFor();
  assert.equal(await restored.getByRole("checkbox", { name: "已查看 src/components/history-panel.ts", exact: true }).isChecked(), true);
  await restored.getByRole("button", { name: "重置查看进度", exact: true }).click();
  await restored.getByRole("button", { name: "工作区更改", exact: true }).click(); assert.equal(await restored.getByLabel("提交说明", { exact: true }).inputValue(), "persisted in the host");
  await restored.waitForFunction(() => document.getElementById("storage-status")?.textContent.includes("已保存到当前工作区"));
  const cleared = await restored.evaluate(() => window.__gwsPreviewHostSaved); await restored.close();
  const fresh = await browser.newPage(); await fresh.addInitScript(({ cleared, stale }) => { window.__gwsPreviewHostSaved = cleared; window.__gwsPreviewSaved = stale; }, { cleared, stale });
  await fresh.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await fresh.getByLabel("文件差异", { exact: true }).waitFor();
  assert.equal(await fresh.getByRole("checkbox", { name: "已查看 src/components/history-panel.ts", exact: true }).isChecked(), false); await fresh.close();
});

test("edits made before a delayed bootstrap survive hydration and storage failures can be retried independently", async () => {
  if (!browser) browser = await launch();
  const page = await browser.newPage(); const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    window.__gwsPreviewEarlyState = true; window.__gwsPreviewDelays = { bootstrap: 1600 };
    window.__gwsPreviewHostSaved = { drafts: { ["D:\\projects\\demo-repository\0work/history-panel\0"]: "older host text" }, reviews: [], onboardingDismissed: false };
  });
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await page.getByRole("button", { name: "工作区更改", exact: true }).click();
  const area = page.getByLabel("提交说明", { exact: true }); await area.fill("typed before bootstrap");
  await page.waitForFunction(() => document.getElementById("storage-status")?.textContent.includes("已保存到当前工作区")); assert.equal(await area.inputValue(), "typed before bootstrap");
  await page.evaluate(() => { window.__gwsPreviewSaveFailure = true; }); await area.fill("still editable while storage fails");
  await page.getByRole("button", { name: "重试保存", exact: true }).waitFor();
  assert.equal(await page.locator(".shell").getAttribute("aria-busy"), "false");
  await page.evaluate(() => { window.__gwsPreviewSaveFailure = false; }); await page.getByRole("button", { name: "重试保存", exact: true }).click();
  await page.waitForFunction(() => document.getElementById("storage-status")?.textContent.includes("已保存到当前工作区"));
  assert.equal(await area.inputValue(), "still editable while storage fails");
  assert.equal(await page.getByRole("button", { name: "重试保存", exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.__gwsPreviewRequests.filter(item => ["commit", "stage", "restore"].includes(item.command)).length), 0);
  assert.deepEqual(errors, []); await page.close();
});

test("walkthrough entry, dismissible onboarding and diagnostics work with keyboard navigation", async () => {
  if (!browser) browser = await launch(); const page = await browser.newPage();
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await page.getByLabel("文件差异", { exact: true }).waitFor();
  await page.getByRole("button", { name: "不再显示使用提示", exact: true }).click(); assert.equal(await page.getByLabel("首次使用提示", { exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.__gwsPreviewHostSaved.onboardingDismissed), true);
  const history = page.getByRole("button", { name: "提交历史", exact: true }); await history.focus(); await history.press("Enter");
  await page.getByLabel("文件差异", { exact: true }).waitFor(); assert.equal(await history.evaluate(node => document.activeElement === node), true);
  await page.locator(".commit-row").first().focus(); await page.keyboard.press("End"); await page.getByLabel("文件差异", { exact: true }).waitFor();
  assert.equal(await page.locator(".commit-row").last().evaluate(node => document.activeElement === node), true);
  await page.keyboard.press("Home"); await page.getByLabel("文件差异", { exact: true }).waitFor(); assert.equal(await page.locator(".commit-row").first().evaluate(node => document.activeElement === node), true);
  await page.getByRole("button", { name: "帮助与诊断", exact: true }).click(); await page.getByLabel("环境诊断结果", { exact: true }).waitFor();
  await page.getByRole("button", { name: "打开使用引导", exact: true }).click(); await page.getByRole("button", { name: "复制诊断摘要", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".shell")?.getAttribute("aria-busy") === "false");
  assert.equal(await page.getByRole("button", { name: "复制诊断摘要", exact: true }).evaluate(node => document.activeElement === node), true);
  const requests = await page.evaluate(() => window.__gwsPreviewRequests); assert.ok(requests.some(item => item.command === "showGuide")); assert.ok(requests.some(item => item.command === "copyDiagnostics"));
  await page.close();
});

test("dark, light and high contrast themes honor editor font size and remain usable in a narrow window", async () => {
  if (!browser) browser = await launch(); const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message)); await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await page.getByLabel("文件差异", { exact: true }).waitFor();
  for (const theme of ["dark", "light", "high-contrast", "high-contrast-light"]) {
    await page.evaluate(theme => {
      document.body.className = "vscode-" + theme;
      const light = theme === "light" || theme === "high-contrast-light", high = theme.includes("high-contrast");
      const vars = { "editor-background": light ? "#ffffff" : "#111419", "sideBar-background": light ? "#f3f3f3" : "#161a20", "foreground": light ? "#202124" : "#f4f4f4", "descriptionForeground": light ? "#525252" : "#c0c0c0", "input-background": light ? "#eeeeee" : "#252525", "widget-border": light ? "#888888" : "#777777", "list-hoverBackground": light ? "#e5e5e5" : "#303030", "list-inactiveSelectionBackground": light ? "#dce5ef" : "#303849", "testing-iconPassed": light ? "#116329" : "#79d8b3", "textLink-foreground": light ? "#005fb8" : "#91b4ff", "focusBorder": high ? light ? "#000000" : "#ffff00" : "#007acc" };
      for (const [key, value] of Object.entries(vars)) document.documentElement.style.setProperty("--vscode-" + key, value);
    }, theme);
    for (const size of [13, 18]) {
      await page.evaluate(size => document.documentElement.style.setProperty("--vscode-font-size", size + "px"), size);
      const font = await page.locator(".commit-subject").first().evaluate(node => parseFloat(getComputedStyle(node).fontSize)); assert.equal(font, size);
      for (const width of [1440, 420]) { await page.setViewportSize({ width, height: 1050 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, theme + "/" + size + "/" + width); }
    }
    await page.screenshot({ path: path.join(root, "test-results/theme-" + theme + ".png"), fullPage: true });
  }
  await page.getByRole("button", { name: "帮助与诊断", exact: true }).click(); await page.getByLabel("环境诊断结果", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); assert.deepEqual(errors, []); await page.close();
});

test("a diagnostics command received during rework opens after the operation without losing its draft", async () => {
  if (!browser) browser = await launch(); const page = await browser.newPage();
  await page.addInitScript(() => { window.__gwsPreviewViewRequestAfter = "rework"; });
  await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href); await page.getByLabel("文件差异", { exact: true }).waitFor();
  await page.getByRole("button", { name: "重新编辑此提交", exact: true }).click(); await page.getByLabel("环境诊断结果", { exact: true }).waitFor();
  await page.getByRole("button", { name: "工作区更改", exact: true }).click(); assert.match(await page.getByLabel("提交说明", { exact: true }).inputValue(), /重新修改后新建 Gerrit 审核/);
  assert.equal(await page.evaluate(() => window.__gwsPreviewRequests.filter(item => item.command === "rework").length), 1); await page.close();
});
