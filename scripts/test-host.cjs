const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { GitRepository, runGit } = require("../dist/git.js");

(async () => {
  const root = path.resolve(__dirname, "..");
  const version = process.env.VSCODE_VERSION;
  if (version && !/^(?:stable|\d+\.\d+\.\d+)$/.test(version)) throw new Error("VSCODE_VERSION must be stable or an exact version");
  if (version && process.env.VSCODE_EXECUTABLE) throw new Error("Use either VSCODE_VERSION or VSCODE_EXECUTABLE so the tested version is unambiguous");
  const executable = version ? await require("@vscode/test-electron").downloadAndUnzipVSCode({ version, cachePath: path.join(root, ".vscode-test"), timeout: 60000 }) : process.env.VSCODE_EXECUTABLE || (process.platform === "win32" ? path.join(process.env.LOCALAPPDATA || "", "Programs/Microsoft VS Code/Code.exe") : process.platform === "darwin" ? "/Applications/Visual Studio Code.app/Contents/MacOS/Electron" : "code");
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "gws-host-"));
  const repoRoot = path.join(base, "repo"); await fs.mkdir(repoRoot);
  await runGit(repoRoot, ["init", "--initial-branch=main", "--template="]);
  for (const [key, value] of [["user.name", "Host Test"], ["user.email", "host@example.test"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"], ["core.hooksPath", path.join(base, "hooks")]]) await runGit(repoRoot, ["config", "--local", key, value]);
  await fs.mkdir(path.join(base, "hooks")); await fs.writeFile(path.join(repoRoot, "smoke.txt"), "host smoke\n");
  const repository = await GitRepository.open(repoRoot); await repository.stage(["smoke.txt"]); const hash = await repository.commit("host test");
  const userData = path.join(base, "user-data"); await fs.mkdir(path.join(userData, "User"), { recursive: true });
  await fs.writeFile(path.join(userData, "User/settings.json"), JSON.stringify({ "security.workspace.trust.enabled": false, "workbench.startupEditor": "none", "window.restoreWindows": "none", "git.autofetch": false, "extensions.autoCheckUpdates": false, "extensions.autoUpdate": false, "telemetry.telemetryLevel": "off", "update.mode": "none", "workbench.enableExperiments": false, "chat.disableAIFeatures": true }));
  const env = { ...process.env, GWS_HOST_REPO: repository.root, GWS_HOST_HASH: hash, GWS_HOST_EXPECTED: version || "local" }; delete env.ELECTRON_RUN_AS_NODE;
  const args = ["--new-window", "--disable-extensions", "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--disable-gpu", "--no-sandbox", "--user-data-dir=" + userData, "--extensions-dir=" + path.join(base, "extensions"), "--extensionDevelopmentPath=" + root, "--extensionTestsPath=" + path.join(root, "test/host.cjs"), repoRoot];
  console.log("Testing isolated VS Code host:", executable);
  const child = spawn(executable, args, { env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const collect = chunk => { const value = chunk.toString(); output += value; if (/GWS_HOST_|AssertionError|test runner|test failed/i.test(value)) process.stdout.write(value); };
  child.stdout.on("data", collect); child.stderr.on("data", collect);
  const timeout = setTimeout(() => { child.kill(); }, 180_000);
  let code;
  try { code = await new Promise((resolve, reject) => { child.once("close", resolve); child.once("error", reject); }); }
  finally { clearTimeout(timeout); }
  const log = "host-" + (version || "local");
  await fs.mkdir(path.join(root, "test-results"), { recursive: true }); await fs.writeFile(path.join(root, "test-results", log + ".log"), output);
  const actual = /GWS_HOST_VERSION: ([\d.]+)/.exec(output)?.[1];
  const passed = code === 0 && output.includes("GWS_HOST_SMOKE_OK") && Boolean(actual);
  await fs.writeFile(path.join(root, "test-results", log + ".json"), JSON.stringify({ target: version || "local", actual, passed }, null, 2) + "\n");
  if (!passed) throw new Error("VS Code host smoke test failed. Logs: test-results/" + log + ".log; isolated profile: " + base);
  const relative = path.relative(os.tmpdir(), base); if (!relative.startsWith("gws-host-") || relative.includes(path.sep)) throw new Error("Unexpected cleanup directory");
  await fs.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(error => console.log("Test profile retained:", error.message));
})().catch(error => { console.error(error); process.exitCode = 1; });
