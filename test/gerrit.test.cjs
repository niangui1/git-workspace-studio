const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { GitRepository, runGit } = require("../dist/git.js");
const { prepareReviewMessage, reviewIds } = require("../dist/gerrit.js");
const OLD = "I" + "1".repeat(40), NEW = "I" + "2".repeat(40);
const temporary = [];
after(async () => {
  for (const directory of temporary) {
    const relative = path.relative(os.tmpdir(), directory);
    assert.ok(relative.startsWith("gws-gerrit-") && !relative.includes(path.sep));
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
});
async function setup() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "gws-gerrit-")); temporary.push(base);
  const root = path.join(base, "repo"); const hooks = path.join(base, "hooks"); await fs.mkdir(root); await fs.mkdir(hooks);
  await runGit(root, ["init", "--initial-branch=main", "--template="]);
  for (const [key, value] of [["user.name", "Gerrit Test"], ["user.email", "gerrit@example.test"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"], ["core.hooksPath", hooks]]) await runGit(root, ["config", "--local", key, value]);
  const repo = await GitRepository.open(root);
  await fs.writeFile(path.join(root, "file.txt"), "initial\n"); await repo.stage(["file.txt"]); const initial = await repo.commit("initial");
  return { repo, root, hooks, initial };
}
async function source(repo, root) {
  await fs.writeFile(path.join(root, "file.txt"), "review content\n"); await repo.stage(["file.txt"]);
  return repo.commit("fix: review content\n\nKeep these details.\n\nChange-Id: " + OLD + "\nSigned-off-by: Test <gerrit@example.test>");
}

test("Gerrit draft modes preserve or remove only review footer identifiers", () => {
  const message = "subject\n\nA body example mentions Change-Id: " + OLD + "\n\nChange-Id: " + OLD + "\nSigned-off-by: Test <test@example.test>\n";
  assert.deepEqual(reviewIds(message), [OLD]);
  assert.equal(prepareReviewMessage(message, "same-change"), message.trimEnd());
  const fresh = prepareReviewMessage(message, "new-change"); assert.deepEqual(reviewIds(fresh), []);
  assert.match(fresh, /body example mentions Change-Id/); assert.match(fresh, /Signed-off-by/);
  const link = "subject\n\nLink: https://review.example.test/id/" + OLD + "\nBug: 123\n";
  assert.deepEqual(reviewIds(link), [OLD]);
  assert.equal(prepareReviewMessage(link, "new-change"), "subject\n\nBug: 123");
  assert.deepEqual(reviewIds("subject\n\nChange-Id: " + OLD + "\nLink: https://review.example.test/id/" + OLD), [OLD]);
});

test("reworking a selected older commit stages exactly its delta, preserves Change-Id and returns to original mixed edits", async () => {
  const { repo, root, initial } = await setup(); const selected = await source(repo, root);
  await fs.writeFile(path.join(root, "later.txt"), "later change\n"); await repo.stage(["later.txt"]); const original = await repo.commit("later commit");
  await fs.writeFile(path.join(root, "file.txt"), "current staged\n"); await repo.stage(["file.txt"]);
  await fs.writeFile(path.join(root, "file.txt"), "current staged\ncurrent unstaged\n");
  await fs.writeFile(path.join(root, "current.txt"), "current untracked\n");
  const cp = await repo.reworkCommit(selected, "review/retry", "same-change", true);
  const status = await repo.status(); assert.equal(status.head, initial); assert.equal(status.branch, "review/retry");
  assert.deepEqual(status.files.map(file => [file.path, file.staged, file.unstaged]), [["file.txt", true, false]]);
  assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "review content\n");
  await assert.rejects(fs.stat(path.join(root, "later.txt")), { code: "ENOENT" });
  assert.equal((await runGit(root, ["rev-parse", "main"])).trim(), original);
  assert.equal((await runGit(root, ["rev-parse", "refs/git-workspace-studio/" + cp.id + "/source"])).trim(), selected);
  const active = (await repo.snapshot(25, "all")).activeRework; assert.equal(active.id, cp.id); assert.deepEqual(reviewIds(active.message), [OLD]);
  await assert.rejects(repo.commit("wrong id\n\nChange-Id: " + NEW), /保留原 Change-Id/);
  await fs.writeFile(path.join(root, "file.txt"), "review content\nsecond edit\n");
  assert.equal((await repo.status()).files[0].unstaged, true); await repo.stage(["file.txt"]);
  const replacement = await repo.commit(active.message); const detail = await repo.detail(replacement);
  assert.deepEqual(detail.commit.parents, [initial]); assert.deepEqual(reviewIds(detail.body), [OLD]);
  assert.equal((await repo.snapshot(25, "all")).activeRework, null);
  await repo.restore(cp.id, true);
  assert.equal((await repo.status()).head, original);
  assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "current staged\ncurrent unstaged\n");
  assert.equal(await runGit(root, ["show", ":file.txt"]), "current staged\n");
  assert.equal(await fs.readFile(path.join(root, "current.txt"), "utf8"), "current untracked\n");
});

test("new review refuses the old id and requires a hook or a new explicit id", async () => {
  const { repo, root } = await setup(); const selected = await source(repo, root);
  const cp = await repo.reworkCommit(selected, "review/new", "new-change", true);
  assert.deepEqual(reviewIds(cp.rework.message), []);
  await assert.rejects(repo.commit(cp.rework.message), /commit-msg hook/);
  await assert.rejects(repo.commit(cp.rework.message + "\nChange-Id: " + OLD), /不能复用原 Change-Id/);
  const hash = await repo.commit(cp.rework.message + "\nChange-Id: " + NEW);
  assert.deepEqual(reviewIds((await repo.detail(hash)).body), [NEW]);
});

test("new review runs the configured commit-msg hook to generate a new Change-Id", async () => {
  const { repo, root, hooks } = await setup(); const selected = await source(repo, root);
  const cp = await repo.reworkCommit(selected, "review/with-hook", "new-change", true);
  await fs.writeFile(path.join(hooks, "commit-msg"), '#!/bin/sh\nprintf "\\nChange-Id: ' + NEW + '\\n" >> "$1"\n', { mode: 0o755 });
  const hash = await repo.commit(cp.rework.message);
  assert.deepEqual(reviewIds((await repo.detail(hash)).body), [NEW]);
  assert.equal(await repo.reviewWarning(hash), null);
});

test("a hook that fails to generate a review id reports that the local commit exists", async () => {
  const { repo, root, hooks } = await setup(); const selected = await source(repo, root);
  const cp = await repo.reworkCommit(selected, "review/noop-hook", "new-change", true);
  await fs.writeFile(path.join(hooks, "commit-msg"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const hash = await repo.commit(cp.rework.message);
  assert.match(await repo.reviewWarning(hash), /已创建/);
  assert.equal((await repo.status()).head, hash); assert.equal((await repo.status()).files.length, 0);
});

test("correcting the base carries only the selected patch and preserves non-UTF-8 and binary bytes", async () => {
  const { repo, root, initial } = await setup();
  await fs.writeFile(path.join(root, "unwanted.txt"), "wrong dependency\n"); await repo.stage(["unwanted.txt"]); await repo.commit("wrong dependency");
  const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]); const binary = Buffer.from([0, 0xff, 1, 2, 0]);
  await fs.writeFile(path.join(root, "text.dat"), bytes); await fs.writeFile(path.join(root, "image.dat"), binary);
  await repo.stage(["text.dat", "image.dat"]); const selected = await repo.commit("selected fix\n\nChange-Id: " + OLD);
  await runGit(root, ["switch", "-c", "target", initial]);
  await fs.writeFile(path.join(root, "target.txt"), "target branch content\n"); await repo.stage(["target.txt"]); const base = await repo.commit("target update");
  const cp = await repo.reworkCommit(selected, "review/correct-base", "new-change", true, base);
  assert.equal((await repo.status()).head, base);
  assert.deepEqual(await fs.readFile(path.join(root, "text.dat")), bytes); assert.deepEqual(await fs.readFile(path.join(root, "image.dat")), binary);
  await assert.rejects(fs.stat(path.join(root, "unwanted.txt")), { code: "ENOENT" });
  assert.equal(await fs.readFile(path.join(root, "target.txt"), "utf8"), "target branch content\n");
  const hash = await repo.commit(cp.rework.message + "\n\nChange-Id: " + NEW);
  assert.deepEqual((await repo.detail(hash)).commit.parents, [base]);
});

test("ignored-file collisions during reapply keep private ignored content intact", async () => {
  const { repo, root } = await setup();
  await fs.writeFile(path.join(root, ".gitignore"), "private.local\n"); await repo.stage([".gitignore"]); const base = await repo.commit("ignore local settings");
  await fs.writeFile(path.join(root, "private.local"), "old tracked settings\n"); await runGit(root, ["add", "--force", "--", "private.local"]); const selected = await repo.commit("old settings\n\nChange-Id: " + OLD);
  await runGit(root, ["switch", "-c", "target", base]);
  await fs.writeFile(path.join(root, "marker.txt"), "new base\n"); await repo.stage(["marker.txt"]); const target = await repo.commit("target");
  await fs.writeFile(path.join(root, "private.local"), "private secret remains\n");
  await assert.rejects(repo.reworkCommit(selected, "review/collision", "new-change", true, target), /未完全完成/);
  assert.equal(await fs.readFile(path.join(root, "private.local"), "utf8"), "private secret remains\n");
  const [checkpoint] = await repo.checkpoints(); assert.equal(checkpoint.state, "failed");
});

test("base conflicts remain visible, can be resolved and staged, and the original workspace can be restored", async () => {
  const { repo, root, initial } = await setup(); const selected = await source(repo, root);
  await runGit(root, ["switch", "-c", "target", initial]);
  await fs.writeFile(path.join(root, "file.txt"), "different target content\n"); await repo.stage(["file.txt"]); const target = await repo.commit("target conflict");
  await assert.rejects(repo.reworkCommit(selected, "review/conflict", "same-change", true, target), /未完全完成/);
  assert.equal((await repo.status()).files[0].conflict, true);
  const [cp] = await repo.checkpoints(); assert.equal(cp.kind, "rework"); assert.equal(cp.state, "conflict");
  await assert.rejects(repo.restore(cp.id, true), /冲突/);
  await fs.writeFile(path.join(root, "file.txt"), "resolved content\n"); await repo.stage(["file.txt"]);
  assert.equal((await repo.snapshot(25, "all")).activeRework.id, cp.id);
  await repo.restore(cp.id, true);
  assert.equal((await repo.status()).branch, "target");
  assert.equal(await fs.readFile(path.join(root, "file.txt"), "utf8"), "different target content\n");
});

test("invalid review context, root commits, dirty workspaces and already-contained bases fail before changing branches", async () => {
  const { repo, root, initial } = await setup(); const selected = await source(repo, root);
  await fs.writeFile(path.join(root, "current.txt"), "unsaved work\n");
  await assert.rejects(repo.reworkCommit(initial, "review/root", "new-change", true), /单父提交/);
  await assert.rejects(repo.reworkCommit(selected, "review/dirty", "new-change"), /保存现场/);
  await assert.rejects(repo.reworkCommit(selected, "review/already", "new-change", true, selected), /已经包含/);
  assert.equal((await repo.status()).branch, "main"); assert.equal((await repo.status()).head, selected);
  assert.deepEqual(await repo.checkpoints(), []);
});
