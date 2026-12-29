const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { execFileSync } = require("node:child_process");
const { chromium } = require("@playwright/test");
const root = path.resolve(__dirname, "..");

(async () => {
  execFileSync(process.execPath, [path.join(__dirname, "make-preview.cjs")], { cwd: root, windowsHide: true });
  const channel = process.env.PLAYWRIGHT_CHANNEL ?? (process.platform === "win32" ? "msedge" : "");
  const browser = await chromium.launch({ headless: true, ...(channel && channel !== "chromium" ? { channel } : {}) });
  try {
    const icon = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
    await icon.setContent('<html><body style="margin:0">' + fs.readFileSync(path.join(root, "media/icon.svg"), "utf8") + "</body></html>");
    await icon.screenshot({ path: path.join(root, "media/icon.png"), omitBackground: true }); await icon.close();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1080 }, deviceScaleFactor: 1 });
    await page.route("**/*", route => route.request().url().startsWith("file:") ? route.continue() : route.abort());
    await page.addInitScript(() => { window.__gwsPreviewHostSaved = { drafts: {}, reviews: [], onboardingDismissed: true }; });
    await page.goto(pathToFileURL(path.join(root, "test-results/preview.html")).href);
    await page.getByLabel("文件差异", { exact: true }).waitFor();
    const output = path.join(root, "docs/images"); fs.mkdirSync(output, { recursive: true });
    await page.getByRole("checkbox", { name: "已查看 src/components/history-panel.ts", exact: true }).check();
    await page.screenshot({ path: path.join(output, "history.png"), fullPage: true });
    await page.getByRole("button", { name: "重新编辑此提交", exact: true }).click();
    await page.getByLabel("提交说明", { exact: true }).fill("fix: 调整 Gerrit 审核依赖并补充恢复检查\n\n将所选提交应用到正确基线，修改后重新暂存并提交。");
    await page.waitForFunction(() => document.querySelector(".shell")?.getAttribute("aria-busy") === "false");
    await page.getByRole("button", { name: "src/workspace/recovery.ts", exact: true }).click();
    await page.getByLabel("文件差异", { exact: true }).waitFor();
    await page.locator(".toast").waitFor({ state: "detached" });
    await page.screenshot({ path: path.join(output, "rework.png") });
    await page.getByRole("button", { name: "Gerrit 审核", exact: true }).click();
    await page.getByRole("button", { name: "配置 Gerrit 连接", exact: true }).click(); await page.getByRole("button", { name: "团队待审", exact: true }).click();
    await page.locator(".review-card").nth(1).waitFor();
    await page.screenshot({ path: path.join(output, "reviews.png") });
    await page.getByRole("button", { name: "帮助与诊断", exact: true }).click(); await page.getByLabel("环境诊断结果", { exact: true }).waitFor();
    await page.screenshot({ path: path.join(output, "diagnostics.png") });
    console.log("Marketplace icon and four screenshots created from the interactive UI with example data.");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
