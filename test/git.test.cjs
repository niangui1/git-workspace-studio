const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { GitRepository, runGit, parseStatus, parseLog, validatePath } = require("../dist/git.js");

const temporary = [];
after(async () => {
  for (const directory of temporary) {
    const relative = path.relative(os.tmpdir(), directory);
    assert.ok(relative.startsWith("gws-test-") && !relative.includes(path.sep));
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
async function setup(initial = true) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "gws-test-")); temporary.push(base);
  const root = path.join(base, "repo"); await fs.mkdir(root);
  await runGit(root, ["init", "--initial-branch=main", "--template="]);
  for (const [key, value] of [["user.name", "Studio Test"], ["user.email", "studio@example.test"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"], ["core.hooksPath", path.join(base, "hooks")]]) await runGit(root, ["config", "--local", key, value]);
  await fs.mkdir(path.join(base, "hooks"));
  const repo = await GitRepository.open(root);
  if (initial) { await fs.writeFile(path.join(root, "file.txt"), "initial\n"); await repo.stage(["file.txt"]); await repo.commit("initial"); }
  return { repo, root, base };
}
async function head(root) { return (await runGit(root, ["rev-parse", "HEAD"])).trim(); }

test("unborn repository supports stage, unstage and first commit", async () => {
  const { repo, root } = await setup(false);
  assert.deepEqual(await repo.history(), []);
  assert.equal((await repo.status()).head, null);
  await fs.writeFile(path.join(root, "首次 文件.txt"), "hello\n");
  await repo.stage(["首次 文件.txt"]); assert.equal((await repo.status()).files[0].staged, true);
  await repo.unstage(["首次 文件.txt"]); assert.equal((await repo.status()).files[0].index, "?");
  await repo.stage(["首次 文件.txt"]);
  await fs.writeFile(path.join(root, "首次 文件.txt"), "hello\nfurther editing\n");
  await repo.unstage(["首次 文件.txt"]);
  assert.equal(await fs.readFile(path.join(root, "首次 文件.txt"), "utf8"), "hello\nfurther editing\n");
  await fs.writeFile(path.join(root, "首次 文件.txt"), "hello\n");
  await repo.stage(["首次 文件.txt"]); const hash = await repo.commit("第一次提交\n\n保留中文与换行。");
  const detail = await repo.detail(hash); assert.equal(detail.base, null); assert.equal(detail.files[0].path, "首次 文件.txt");
  assert.equal(detail.files[0].additions, 1); assert.equal(detail.files[0].deletions, 0);
  assert.match((await repo.diff({ scope: "commit", hash, path: "首次 文件.txt" })).patch, /\+hello/);
  assert.match(await repo.fileContent(hash, "首次 文件.txt"), /hello/);
  assert.equal((await repo.status()).files.length, 0);
});

test("saving and returning preserves split index, unstaged content and untracked files", async () => {
  const { repo, root } = await setup(); const original = await head(root);
  await fs.writeFile(path.join(root, "file.txt"), "staged\n"); await repo.stage(["file.txt"]);
  await fs.writeFile(path.join(root, "file.txt"), "staged\nunstaged\n");
  await fs.writeFile(path.join(root, "未跟踪.txt"), "new content\n");
  const checkpoint = await repo.continueFrom(original, "work/history", true);
  assert.equal(checkpoint.state, "switched"); assert.ok(checkpoint.stashHash);
  assert.equal((await repo.status()).branch, "work/history"); assert.equal((await repo.status()).files.length, 0);
  assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "initial\n");
  await fs.writeFile(path.join(root, "new-branch.txt"), "committed on new branch\n"); await repo.stage(["new-branch.txt"]);
  const newCommit = await repo.commit("new branch commit");
  await fs.writeFile(path.join(root, "in-progress.txt"), "keep this too\n");
  // Even a manually dropped stash remains reachable through the plugin's backup ref.
  await runGit(root, ["stash", "drop", "stash@{0}"]);
  assert.equal((await runGit(root, ["rev-parse", "refs/git-workspace-studio/" + checkpoint.id + "/stash"])).trim(), checkpoint.stashHash);
  const restored = await repo.restore(checkpoint.id, true); assert.equal(restored.state, "restored");
  const status = await repo.status(); assert.equal(status.branch, "main"); assert.equal(status.head, original);
  assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "staged\nunstaged\n");
  assert.equal(await runGit(root, ["show", ":file.txt"]), "staged\n");
  assert.equal(await fs.readFile(path.join(root, "未跟踪.txt"), "utf8"), "new content\n");
  assert.equal((await runGit(root, ["rev-parse", "work/history"])).trim(), newCommit);
  const savedReturn = (await repo.checkpoints()).find(item => item.kind === "return"); assert.ok(savedReturn.stashHash);
  assert.match(await runGit(root, ["show", savedReturn.stashHash + "^3:in-progress.txt"]), /keep this too/);
  await assert.rejects(repo.restore(checkpoint.id, true), /重复应用/);
});

test("dirty workspaces require an explicit save and branch validation happens before stashing", async () => {
  const { repo, root } = await setup(); const hash = await head(root);
  await fs.writeFile(path.join(root, "file.txt"), "dirty\n");
  await assert.rejects(repo.continueFrom(hash, "work/no-save"), /保存现场/);
  await assert.rejects(repo.continueFrom(hash, "main", true), /已存在/);
  await assert.rejects(repo.continueFrom(hash, "--force", true), /有效/);
  await assert.rejects(repo.continueFrom("--all", "work/bad", true), /完整提交/);
  assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "dirty\n");
  assert.equal((await repo.status()).branch, "main"); assert.equal((await runGit(root, ["stash", "list"])).trim(), "");
  assert.deepEqual(await repo.checkpoints(), []);
});

test("ignored collisions stop checkout without overwriting the ignored file", async () => {
  const { repo, root } = await setup();
  await fs.writeFile(path.join(root, "local.env"), "historical content\n"); await repo.stage(["local.env"]); const historical = await repo.commit("track config");
  await runGit(root, ["rm", "--", "local.env"]); await fs.writeFile(path.join(root, ".gitignore"), "local.env\n"); await repo.stage([".gitignore"]); await repo.commit("ignore local config");
  await fs.writeFile(path.join(root, "local.env"), "private local content\n");
  assert.equal((await repo.status()).files.length, 0);
  await assert.rejects(repo.continueFrom(historical, "work/ignored", true), /overwritten|overwrite|ignored|untracked/i);
  assert.equal(await fs.readFile(path.join(root, "local.env"), "utf8"), "private local content\n");
  assert.equal((await repo.status()).branch, "main");
  const [checkpoint] = await repo.checkpoints(); assert.equal(checkpoint.state, "failed");
});

test("worktree development leaves current dirty files and branch unchanged", async () => {
  const { repo, root, base } = await setup(); const hash = await head(root);
  await fs.writeFile(path.join(root, "file.txt"), "current dirty content\n");
  const target = path.join(base, "独立工作树"); await repo.createWorktree(hash, "work/independent", target);
  const other = await GitRepository.open(target); assert.equal((await other.status()).branch, "work/independent");
  assert.equal(await fs.readFile(path.join(target, "file.txt"), "utf8"), "initial\n");
  assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "current dirty content\n");
  assert.equal((await repo.status()).branch, "main"); assert.deepEqual(await repo.checkpoints(), []);
  await assert.rejects(repo.createWorktree(hash, "work/nested", path.join(root, "nested")), /仓库目录之外/);
  await assert.rejects(repo.createWorktree(hash, "work/existing", target), /已存在/);
});

test("history and commit diffs preserve merges, renames and Chinese paths", async () => {
  const { repo, root } = await setup(); const initial = await head(root);
  await runGit(root, ["switch", "-c", "feature"]);
  await fs.writeFile(path.join(root, "功能.txt"), "feature\n"); await repo.stage(["功能.txt"]); const feature = await repo.commit("feat: add feature");
  await runGit(root, ["switch", "main"]);
  await fs.writeFile(path.join(root, "main.txt"), "main\n"); await repo.stage(["main.txt"]); const main = await repo.commit("main change");
  await runGit(root, ["merge", "--no-ff", "feature", "-m", "merge feature"]); const merge = await head(root);
  await runGit(root, ["mv", "--", "功能.txt", "改名 功能.txt"]); const rename = await repo.commit("rename feature");
  const commits = await repo.history(); assert.equal(commits[0].hash, rename);
  assert.deepEqual(commits.find(commit => commit.hash === merge).parents, [main, feature]);
  assert.equal(commits.at(-1).hash, initial);
  const detail = await repo.detail(merge); assert.equal(detail.files[0].path, "功能.txt"); assert.equal(detail.base, main);
  const renamed = await repo.detail(rename); assert.equal(renamed.files[0].originalPath, "功能.txt"); assert.equal(renamed.files[0].path, "改名 功能.txt");
  assert.equal(renamed.files[0].additions, 0); assert.equal(renamed.files[0].deletions, 0);
  assert.match((await repo.diff({ scope: "commit", hash: rename, path: "改名 功能.txt" })).patch, /rename from/);
  assert.equal((await repo.history(1)).length, 1); assert.equal((await repo.history(20, "refs/heads/feature"))[0].hash, feature);
  await assert.rejects(repo.diff({ scope: "commit", hash: merge, path: "not-in-commit.txt" }), /不属于/);
  const tree = (await runGit(root, ["rev-parse", "HEAD^{tree}"])).trim();
  const metadata = (await runGit(root, ["commit-tree", tree], { input: "internal metadata\n" })).trim();
  for (const ref of ["refs/notes/example", "refs/git-workspace-studio-fetch/temporary", "refs/git-workspace-studio/example/head"]) await runGit(root, ["update-ref", ref, metadata]);
  assert.ok(!(await repo.history()).some(commit => commit.hash === metadata));
});

test("moved original branches refuse automatic restoration and retain all backups", async () => {
  const { repo, root } = await setup(); const first = await head(root);
  await fs.writeFile(path.join(root, "main.txt"), "main\n"); await repo.stage(["main.txt"]); const second = await repo.commit("second");
  await fs.writeFile(path.join(root, "file.txt"), "original uncommitted\n");
  const checkpoint = await repo.continueFrom(first, "work/old", true);
  await runGit(root, ["update-ref", "refs/heads/main", first, second]);
  await fs.writeFile(path.join(root, "current.txt"), "current work\n");
  await assert.rejects(repo.restore(checkpoint.id, true), /原分支已移动/);
  assert.equal((await repo.status()).branch, "work/old"); assert.equal(await fs.readFile(path.join(root, "current.txt"), "utf8"), "current work\n");
  assert.equal((await repo.checkpoints()).length, 1);
});

test("unresolved conflicts and active operations block historical switching", async () => {
  const { repo, root } = await setup(); const first = await head(root);
  await runGit(root, ["switch", "-c", "feature"]); await fs.writeFile(path.join(root, "file.txt"), "feature\n"); await repo.stage(["file.txt"]); await repo.commit("feature");
  await runGit(root, ["switch", "main"]); await fs.writeFile(path.join(root, "file.txt"), "main\n"); await repo.stage(["file.txt"]); await repo.commit("main");
  await assert.rejects(runGit(root, ["merge", "feature"]));
  const status = await repo.status(); assert.equal(status.operation, "合并"); assert.ok(status.files[0].conflict);
  await assert.rejects(repo.continueFrom(first, "work/conflict", true), /合并/);
  await assert.rejects(repo.commit("cannot commit unresolved"), /合并/);
  assert.deepEqual(await repo.checkpoints(), []);
});

test("operation locks and malformed recovery records fail without overwriting user files", async () => {
  const { repo, root } = await setup(); await fs.writeFile(path.join(root, "new.txt"), "new\n");
  const directory = path.join(repo.commonDir, "git-workspace-studio"); await fs.mkdir(directory, { recursive: true });
  const lock = path.join(directory, "operation.lock"); await fs.writeFile(lock, "locked");
  await assert.rejects(repo.stage(["new.txt"]), /另一个/); await fs.unlink(lock);
  await repo.stage(["new.txt"]); await repo.commit("new");
  const checkpoint = await repo.continueFrom(await head(root), "work/check-record", true);
  const file = (await fs.readdir(directory)).find(name => name.endsWith(".json"));
  await fs.writeFile(path.join(directory, file), "[{}]");
  await assert.rejects(repo.checkpoints(), /格式损坏/);
  await assert.rejects(repo.restore(checkpoint.id, true), /格式损坏/);
  assert.equal(await fs.readFile(path.join(directory, file), "utf8"), "[{}]");
});

test("staging and committing uses literal paths and never interprets message text as shell", async () => {
  const { repo, root } = await setup();
  for (const name of ["[literal].txt", "--force", "$(not-a-command).txt"]) await fs.writeFile(path.join(root, name), "hello\n");
  await repo.stage(["[literal].txt"]);
  assert.deepEqual((await repo.status()).files.filter(file => file.staged).map(file => file.path), ["[literal].txt"]);
  await repo.stage(["--force", "$(not-a-command).txt"]);
  const hash = await repo.commit("literal $(touch injected) & powershell\n\nDo not execute this.");
  assert.match((await repo.detail(hash)).body, /\$\(touch injected\)/);
  assert.equal((await repo.status()).files.length, 0);
  await assert.rejects(repo.stage(["not-present"]), /状态已变化/);
});

test("working and staged diffs use the correct sides of the index", async () => {
  const { repo, root } = await setup();
  await fs.writeFile(path.join(root, "file.txt"), "staged version\n"); await repo.stage(["file.txt"]);
  await fs.writeFile(path.join(root, "file.txt"), "working version\n");
  assert.match((await repo.diff({ scope: "staged", path: "file.txt" })).patch, /\+staged version/);
  const working = await repo.diff({ scope: "working", path: "file.txt" }); assert.match(working.patch, /-staged version/); assert.match(working.patch, /\+working version/);
  await repo.unstage(["file.txt"]); assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "working version\n");
  await fs.writeFile(path.join(root, "new.txt"), "new file\n"); assert.match((await repo.diff({ scope: "working", path: "new.txt" })).patch, /\+new file/);
});

test("parsers and path guards handle nul-delimited names and reject traversal", () => {
  const files = parseStatus("R  new name.txt\0old name.txt\0?? 换行\n文件.txt\0MM both.txt\0");
  assert.equal(files[0].originalPath, "old name.txt"); assert.equal(files[1].path, "换行\n文件.txt"); assert.ok(files[2].staged && files[2].unstaged);
  for (const name of ["../secret", "/absolute", "C:/outside", "safe/../../bad", ".git/config", "safe\\outside", "nul\0file"]) assert.throws(() => validatePath(name));
  assert.deepEqual(parseLog(""), []);
});

test("staged renames with further edits can be previewed, restaged and unstaged", async () => {
  const { repo, root } = await setup();
  await runGit(root, ["mv", "--", "file.txt", "renamed.txt"]);
  await fs.writeFile(path.join(root, "renamed.txt"), "initial\nextra edit\n");
  const descriptor = await repo.diffDescriptor({ scope: "working", path: "renamed.txt" }); assert.equal(descriptor.originalPath, undefined);
  assert.match((await repo.diff({ scope: "working", path: "renamed.txt" })).patch, /\+extra edit/);
  await repo.stage(["renamed.txt"]); assert.equal((await repo.status()).files.some(file => file.unstaged), false);
  await repo.unstage(["renamed.txt"]); assert.equal(await fs.readFile(path.join(root, "renamed.txt"), "utf8"), "initial\nextra edit\n");
});

test("deleted and binary files have correct diff descriptors", async () => {
  const { repo, root } = await setup();
  await fs.unlink(path.join(root, "file.txt"));
  assert.equal((await repo.diffDescriptor({ scope: "working", path: "file.txt" })).deleted, true);
  await repo.stage(["file.txt"]);
  const deleted = await repo.commit("delete tracked file");
  assert.equal((await repo.diffDescriptor({ scope: "commit", hash: deleted, path: "file.txt" })).deleted, true);
  await fs.writeFile(path.join(root, "binary.dat"), Buffer.from([0, 1, 2, 3]));
  assert.equal((await repo.diff({ scope: "working", path: "binary.dat" })).binary, true);
  await repo.stage(["binary.dat"]); assert.equal((await repo.diff({ scope: "staged", path: "binary.dat" })).binary, true);
  const binary = await repo.commit("binary file"); const detail = await repo.detail(binary);
  assert.equal(detail.files[0].additions, null); assert.equal(detail.files[0].deletions, null);
});

test("selecting a historical node restores its exact tree and new commits start from that node", async () => {
  const { repo, root } = await setup(); const node = await head(root);
  await fs.writeFile(path.join(root, "file.txt"), "newer committed version\n");
  await fs.writeFile(path.join(root, "later.txt"), "only in newer commit\n");
  await repo.stage(["file.txt", "later.txt"]); const newer = await repo.commit("newer version");
  await fs.writeFile(path.join(root, "file.txt"), "current unfinished edit\n");
  const checkpoint = await repo.continueFrom(node, "work/selected-node", true);
  assert.equal(await head(root), node); assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "initial\n");
  await assert.rejects(fs.stat(path.join(root, "later.txt")), { code: "ENOENT" });
  await fs.writeFile(path.join(root, "file.txt"), "fix based on old node\n"); await repo.stage(["file.txt"]);
  const next = await repo.commit("fix from selected node"); assert.deepEqual((await repo.detail(next)).commit.parents, [node]);
  assert.equal((await runGit(root, ["rev-parse", "main"])).trim(), newer);
  await repo.restore(checkpoint.id, true);
  assert.equal(await head(root), newer); assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "current unfinished edit\n");
  assert.equal(await fs.readFile(path.join(root, "later.txt"), "utf8"), "only in newer commit\n");
});

test("comparing arbitrary nodes supports rename, deletion, reverse and empty ranges", async () => {
  const { repo, root } = await setup(); const initial = await head(root);
  await fs.writeFile(path.join(root, "added.txt"), "added\n"); await repo.stage(["added.txt"]); const added = await repo.commit("add file");
  await runGit(root, ["mv", "file.txt", "renamed.txt"]); await repo.commit("rename file");
  await runGit(root, ["rm", "added.txt"]); const last = await repo.commit("delete added file");
  const comparison = await repo.compare(initial, last);
  assert.equal(comparison.from.hash, initial); assert.equal(comparison.to.hash, last);
  assert.equal(comparison.files.length, 1); assert.equal(comparison.files[0].originalPath, "file.txt");
  const diff = await repo.diff({ scope: "range", base: initial, hash: last, path: "renamed.txt" });
  assert.match(diff.patch, /rename from file.txt/);
  const deletion = await repo.diffDescriptor({ scope: "range", base: added, hash: last, path: "added.txt" });
  assert.equal(deletion.deleted, true);
  assert.equal((await repo.compare(last, added)).files.find(file => file.path === "added.txt").status, "A");
  assert.deepEqual((await repo.compare(last, last)).files, []);
  await assert.rejects(repo.compare("--all", last), /有效/);
  await assert.rejects(repo.diff({ scope: "range", base: initial, hash: last, path: "missing" }), /不属于/);
});

test("staging more than a Windows command line of literal paths uses stdin and preserves further edits", async () => {
  const { repo, root } = await setup(false);
  const names = Array.from({ length: 350 }, (_, i) => "file-" + i + "-" + "x".repeat(100) + ".txt");
  assert.ok(names.join(" ").length > 32767);
  await Promise.all(names.map(name => fs.writeFile(path.join(root, name), "staged\n")));
  await repo.stage(names);
  await fs.writeFile(path.join(root, names[0]), "staged\nmodified later\n");
  await repo.unstage(names);
  assert.equal((await repo.status()).files.filter(file => file.staged).length, 0);
  assert.equal(await fs.readFile(path.join(root, names[0]), "utf8"), "staged\nmodified later\n");
  await repo.stage(names); await repo.commit("large path batch");
  await Promise.all(names.map(name => fs.appendFile(path.join(root, name), "another line\n")));
  await repo.stage(names); await repo.unstage(names);
  assert.equal((await repo.status()).files.filter(file => file.staged).length, 0);
  assert.match(await fs.readFile(path.join(root, names[0]), "utf8"), /another line/);
});

test("review preflight detects dependency divergence, missing and reused IDs without altering the working scene", async () => {
  const { repo, root } = await setup(); const initial = await head(root);
  const tree = (await runGit(root, ["rev-parse", "HEAD^{tree}"])).trim();
  const id = "I" + "1".repeat(40);
  async function make(message, parents = [initial]) { return (await runGit(root, ["commit-tree", tree, ...parents.flatMap(hash => ["-p", hash])], { input: message + "\n" })).trim(); }
  const first = await make("first\n\nChange-Id: " + id);
  const second = await make("second\n\nChange-Id: " + id, [first]);
  const missing = await make("missing id", [second]);
  const side = await make("side\n\nChange-Id: I" + "2".repeat(40));
  const merged = await make("merge\n\nChange-Id: I" + "3".repeat(40), [missing, side]);
  const advanced = await make("upstream moved");
  await runGit(root, ["branch", "review-chain", merged]);
  await runGit(root, ["update-ref", "refs/heads/main", advanced]);
  await runGit(root, ["switch", "review-chain"]);
  await fs.writeFile(path.join(root, "file.txt"), "staged\n"); await repo.stage(["file.txt"]);
  await fs.writeFile(path.join(root, "file.txt"), "staged\nworking\n");
  const before = { status: await repo.status(), index: await runGit(root, ["show", ":file.txt"]), content: await fs.readFile(path.join(root, "file.txt"), "utf8") };
  const report = await repo.preflight("refs/heads/main");
  assert.equal(report.total, 5); assert.equal(report.behind, 1); assert.equal(report.dirty, 1); assert.equal(report.limited, false);
  assert.deepEqual(report.mergeBases, [initial]); assert.equal(report.head, merged); assert.equal(report.targetHash, advanced);
  assert.match(report.commits.find(item => item.commit.hash === missing).issues.join(), /缺少/);
  for (const hash of [first, second]) assert.match(report.commits.find(item => item.commit.hash === hash).issues.join(), /复用/);
  assert.match(report.commits.find(item => item.commit.hash === merged).issues.join(), /合并提交/);
  assert.equal(report.commits.at(-1).commit.hash, merged);
  assert.deepEqual({ status: await repo.status(), index: await runGit(root, ["show", ":file.txt"]), content: await fs.readFile(path.join(root, "file.txt"), "utf8") }, before);
  await assert.rejects(repo.preflight("--all"), /不存在/);
  assert.equal((await repo.preflight("refs/heads/review-chain")).total, 0);
  const unrelated = await make("unrelated root", []); await runGit(root, ["branch", "unrelated", unrelated]);
  assert.deepEqual((await repo.preflight("refs/heads/unrelated")).mergeBases, []);
});

test("review preflight bounds long histories and includes the current HEAD", async () => {
  const { repo, root } = await setup(); const initial = await head(root);
  let stream = "";
  for (let i = 1; i <= 205; i++) { const message = "review " + i + "\n\nChange-Id: I" + i.toString(16).padStart(40, "0") + "\n"; stream += "commit refs/heads/long-review\ncommitter Test <test@example.test> " + (1700000000 + i) + " +0000\ndata " + Buffer.byteLength(message) + "\n" + message + (i === 1 ? "from " + initial + "\n" : "") + "\n"; }
  await runGit(root, ["fast-import", "--quiet"], { input: stream }); await runGit(root, ["switch", "long-review"]);
  const report = await repo.preflight("refs/heads/main");
  assert.equal(report.total, 205); assert.equal(report.limited, true); assert.equal(report.commits.length, 200);
  assert.equal(report.commits[0].commit.subject, "review 6"); assert.equal(report.commits.at(-1).commit.hash, await head(root));
  assert.ok(report.commits.every(item => item.issues.length === 0));
});
