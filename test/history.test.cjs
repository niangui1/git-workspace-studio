const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { GitRepository, runGit } = require("../dist/git.js");
const { parseFileHistory, parseWorktrees } = require("../dist/history.js");
const temporary = [];
after(async () => { for (const base of temporary) { const relative = path.relative(os.tmpdir(), base); assert.ok(relative.startsWith("gws-history-") && !relative.includes(path.sep)); await fs.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } });
async function fixture() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "gws-history-")); temporary.push(base);
  const root = path.join(base, "repo"); await fs.mkdir(root); await fs.mkdir(path.join(base, "hooks"));
  await runGit(root, ["init", "--initial-branch=main", "--template="]);
  for (const [key, value] of [["user.name", "File History"], ["user.email", "file@example.test"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"], ["core.hooksPath", path.join(base, "hooks")]]) await runGit(root, ["config", "--local", key, value]);
  return { root, base, repo: await GitRepository.open(root) };
}
async function writeCommit(f, name, content, message) { await fs.writeFile(path.join(f.root, name), content); await f.repo.stage([name]); return f.repo.commit(message); }

test("file history follows renames, keeps original parents and paths, paginates from a fixed commit and includes deletions", async () => {
  const f = await fixture(); const first = await writeCommit(f, "旧 文件[1].txt", "one\ntwo\nthree\n", "first file");
  await writeCommit(f, "unrelated.txt", "other\n", "unrelated change");
  await runGit(f.root, ["mv", "--", "旧 文件[1].txt", "new 文件[1].txt"]); const renamed = await f.repo.commit("rename file");
  const edited = await writeCommit(f, "new 文件[1].txt", "one\ntwo\nthree\nfour\n", "edit renamed file");
  const before = await runGit(f.root, ["status", "--porcelain=v1", "-z"]);
  const limited = await f.repo.fileHistory("new 文件[1].txt", "HEAD", 2);
  assert.equal(limited.startHash, edited); assert.equal(limited.hasMore, true); assert.deepEqual(limited.entries.map(item => item.commit.hash), [edited, renamed]);
  assert.equal(limited.entries[1].originalPath, "旧 文件[1].txt"); assert.equal(limited.entries[1].status, "R");
  const recent = await writeCommit(f, "new 文件[1].txt", "one\ntwo\nthree\nfour\nfive\n", "later change");
  const page = await f.repo.fileHistory(limited.path, limited.startHash, 10);
  assert.deepEqual(page.entries.map(item => item.commit.hash), [edited, renamed, first]); assert.equal(page.entries[2].path, "旧 文件[1].txt");
  assert.match((await f.repo.diff({ scope: "commit", hash: first, path: page.entries[2].path })).patch, /\+one/);
  const actualParents = (await runGit(f.root, ["show", "--no-patch", "--format=%P", renamed])).trim().split(" "); assert.deepEqual(page.entries[1].commit.parents, actualParents);
  await runGit(f.root, ["rm", "--", "new 文件[1].txt"]); const deleted = await f.repo.commit("delete file");
  const history = await f.repo.fileHistory("new 文件[1].txt"); assert.equal(history.entries[0].status, "D"); assert.equal(history.entries[0].commit.hash, deleted); assert.equal(history.entries[1].commit.hash, recent);
  assert.equal(await runGit(f.root, ["status", "--porcelain=v1", "-z"]), before);
});

test("file history treats paths literally, handles unborn and missing files and rejects unsafe paths or revisions", async () => {
  const f = await fixture(); assert.deepEqual((await f.repo.fileHistory("not-created.txt")).entries, []);
  const literal = await writeCommit(f, "-file[1].txt", "literal\n", "literal path");
  await writeCommit(f, "-file1.txt", "glob match\n", "different path");
  assert.deepEqual((await f.repo.fileHistory("-file[1].txt")).entries.map(item => item.commit.hash), [literal]);
  assert.deepEqual((await f.repo.fileHistory("missing.txt")).entries, []);
  assert.equal((await f.repo.fileHistory("-file[1].txt", "refs/heads/main")).entries.length, 1);
  for (const file of ["../outside", ".git/config", "/absolute", "a\0b", "a\\b"]) await assert.rejects(f.repo.fileHistory(file), /路径/);
  for (const ref of ["--all", "main; echo unsafe", "HEAD~1", "refs/heads/absent"]) await assert.rejects(f.repo.fileHistory("-file[1].txt", ref));
  for (const limit of [0, -1, 501, NaN, 1.5]) await assert.rejects(f.repo.fileHistory("-file[1].txt", "HEAD", limit), /500/);
  if (process.platform !== "win32") { const strange = "tab\tline\nname.txt"; await writeCommit(f, strange, "special\n", "special path"); assert.equal((await f.repo.fileHistory(strange)).entries[0].path, strange); }
  assert.equal(await runGit(f.root, ["status", "--porcelain"]), "");
});

test("worktree overview reports clean, dirty, detached, locked and missing directories without changing the workspaces", async () => {
  const f = await fixture(); const hash = await writeCommit(f, "file.txt", "initial\n", "initial");
  const linked = path.join(f.base, "linked"), stale = path.join(f.base, "stale");
  await runGit(f.root, ["worktree", "add", "--detach", "--", linked, hash]); await runGit(f.root, ["worktree", "add", "-b", "work/stale", "--", stale, hash]);
  await fs.appendFile(path.join(linked, "file.txt"), "staged\n"); const linkedRepo = await GitRepository.open(linked); await linkedRepo.stage(["file.txt"]);
  await fs.appendFile(path.join(linked, "file.txt"), "unstaged\n"); await fs.writeFile(path.join(linked, "extra.txt"), "untracked\n");
  await runGit(f.root, ["worktree", "lock", "--reason", "keep review", "--", linked]);
  assert.equal(path.dirname(path.resolve(stale)), path.resolve(f.base)); await fs.rm(stale, { recursive: true });
  const before = await runGit(linked, ["status", "--porcelain=v1", "-z"]), index = await runGit(linked, ["show", ":file.txt"]);
  const overview = await f.repo.worktrees(); assert.equal(overview.total, 3); assert.equal(overview.limited, false);
  assert.equal(overview.items.find(item => item.current).files, 0);
  const normalized = value => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  const linkedReal = await fs.realpath(linked), staleReal = path.join(await fs.realpath(f.base), "stale");
  const item = overview.items.find(item => normalized(item.path) === normalized(linkedReal)); assert.ok(item, JSON.stringify(overview)); assert.equal(item.detached, true); assert.equal(item.branch, null); assert.equal(item.files, 2); assert.equal(item.staged, 1); assert.equal(item.locked, "keep review");
  assert.ok(overview.items.find(item => normalized(item.path) === normalized(staleReal)).prunable);
  assert.equal((await f.repo.linkedWorktree(linked)).root, await fs.realpath(linked));
  await assert.rejects(f.repo.linkedWorktree(stale)); await assert.rejects(f.repo.linkedWorktree(f.base));
  assert.equal(await runGit(linked, ["status", "--porcelain=v1", "-z"]), before); assert.equal(await runGit(linked, ["show", ":file.txt"]), index); assert.equal(await fs.readFile(path.join(linked, "file.txt"), "utf8"), "initial\nstaged\nunstaged\n");
  await fs.rename(path.join(linked, ".git"), path.join(linked, ".git.saved")); await runGit(linked, ["init", "--initial-branch=other", "--template="]);
  await assert.rejects(f.repo.linkedWorktree(linked), /另一个仓库/);
});

test("NUL-delimited history and worktree parsers preserve unusual names and reject malformed records", () => {
  const hash = "a".repeat(40), old = "old\nfile.txt", next = "new\tfile.txt";
  const raw = ["", hash, "", "Alice", "2026-12-29T00:00:00Z", "rename", "", "", "\nR100", old, next, ""].join("\0");
  const entry = parseFileHistory(raw, next)[0]; assert.equal(entry.path, next); assert.equal(entry.originalPath, old);
  assert.throws(() => parseFileHistory(["", hash, "", "Alice"].join("\0"), "file.txt"));
  assert.throws(() => parseFileHistory(raw.replace(old, "../outside"), next), /路径/);
  const items = parseWorktrees(["worktree /tmp/path\nwith space", "HEAD " + hash, "detached", "locked reason\nline", "", "worktree /tmp/bare", "bare", "", ""].join("\0"));
  assert.equal(items[0].path, "/tmp/path\nwith space"); assert.equal(items[0].locked, "reason\nline"); assert.equal(items[1].bare, true);
  assert.throws(() => parseWorktrees("HEAD malformed\0"));
});
