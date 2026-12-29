const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { GitRepository, runGit } = require("../dist/git.js");
const { parseReviewRef } = require("../dist/team.js");

const temporary = [];
after(async () => {
  for (const directory of temporary) {
    const relative = path.relative(os.tmpdir(), directory);
    assert.ok(relative.startsWith("gws-team-") && !relative.includes(path.sep));
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

async function identity(root, name, hooks) {
  for (const [key, value] of [["user.name", name], ["user.email", name + "@example.test"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"], ["core.hooksPath", hooks]]) await runGit(root, ["config", "--local", key, value]);
}
async function commit(root, name, contents, message) {
  await fs.writeFile(path.join(root, name), contents);
  await runGit(root, ["add", "--", name]);
  await runGit(root, ["commit", "-m", message]);
  return (await runGit(root, ["rev-parse", "HEAD"])).trim();
}
async function scene(root) {
  return {
    head: await runGit(root, ["rev-parse", "HEAD"]),
    branch: await runGit(root, ["symbolic-ref", "HEAD"]),
    status: await runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    staged: await runGit(root, ["diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv"]),
    working: await fs.readFile(path.join(root, "file.txt"), "utf8"),
    untracked: await fs.readFile(path.join(root, "未跟踪.txt"), "utf8"),
    fetchHead: await fs.readFile(path.join(root, ".git/FETCH_HEAD"), "utf8"),
  };
}

test("Gerrit review refs accept exact patch sets and reject commands, options and wrong suffixes", () => {
  assert.deepEqual(parseReviewRef("12345/2"), { source: "refs/changes/45/12345/2", change: "12345", patchSet: "2" });
  assert.equal(parseReviewRef("  refs/changes/05/5/1  ").source, "refs/changes/05/5/1");
  for (const input of ["", "12345", "12345/0", "0/1", "012345/2", "refs/changes/44/12345/2", "refs/changes/45/12345/meta", "--all", "git fetch origin refs/changes/45/12345/2", "12345/2; echo test", "refs/heads/main", "12345/2\0"]) assert.throws(() => parseReviewRef(input));
});

test("team fetch and Gerrit imports expose colleagues' commits while preserving the entire working scene", { timeout: 300_000 }, async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "gws-team-")); temporary.push(base);
  const root = path.join(base, "alice"), peer = path.join(base, "bob"), remote = path.join(base, "remote.git"), hooks = path.join(base, "hooks");
  await Promise.all([fs.mkdir(root), fs.mkdir(hooks)]);
  await runGit(base, ["init", "--bare", "--initial-branch=main", "--template=", remote]);
  await runGit(root, ["init", "--initial-branch=main", "--template="]);
  await identity(root, "Alice", hooks);
  const initial = await commit(root, "file.txt", "initial\n", "initial shared commit");
  await runGit(root, ["remote", "add", "origin", remote]);
  await runGit(root, ["push", "--set-upstream", "origin", "main"]);
  await runGit(base, ["clone", "--template=", "--", remote, peer]);
  await identity(peer, "Bob", hooks);
  const repo = await GitRepository.open(root);
  const original = await repo.snapshot(100, "all");
  assert.equal(original.team.upstream, "refs/remotes/origin/main");
  assert.equal(original.team.comparison.ahead, 0);
  assert.equal(original.team.comparison.behind, 0);
  assert.equal(original.team.lastFetch, null);

  const local = await commit(root, "alice.txt", "local development\n", "Alice local development");
  const teammate = await commit(peer, "同事修改.txt", "Bob's shared change\n", "Bob team change");
  await runGit(peer, ["push", "origin", "main", "HEAD:refs/heads/protected"]);
  await runGit(peer, ["tag", "team-tag"]); await runGit(peer, ["push", "origin", "refs/tags/team-tag"]);
  await runGit(root, ["branch", "protected", initial]);
  await runGit(root, ["update-ref", "refs/remotes/origin/deleted", initial]);
  await runGit(root, ["config", "fetch.prune", "true"]);
  await runGit(root, ["config", "remote.origin.tagOpt", "--tags"]);
  await fs.writeFile(path.join(root, "file.txt"), "staged\n"); await repo.stage(["file.txt"]);
  await fs.writeFile(path.join(root, "file.txt"), "staged\nunstaged\n");
  await fs.writeFile(path.join(root, "未跟踪.txt"), "keep new file\n");
  await fs.writeFile(path.join(root, ".git/FETCH_HEAD"), "fixture marker\n");
  const before = await scene(root);
  assert.ok(!(await repo.history()).some(item => item.hash === teammate));

  const record = await repo.fetchTeam("origin");
  assert.equal(record.remote, "origin"); assert.equal(record.changedBranches, 2);
  assert.deepEqual(await scene(root), before);
  const snapshot = await repo.snapshot(100, "all");
  assert.equal(snapshot.team.comparison.ahead, 1); assert.equal(snapshot.team.comparison.behind, 1);
  assert.deepEqual(snapshot.team.comparison.localOnly, [local]);
  assert.deepEqual(snapshot.team.comparison.otherOnly, [teammate]);
  assert.deepEqual(snapshot.team.lastFetch, record);
  assert.equal(snapshot.commits.find(item => item.hash === teammate).author, "Bob");
  assert.equal((await repo.detail(teammate)).files[0].path, "同事修改.txt");
  assert.match((await repo.diff({ scope: "commit", hash: teammate, path: "同事修改.txt" })).patch, /\+Bob's shared change/);
  assert.ok(snapshot.refs.some(ref => ref.fullName === "refs/remotes/origin/deleted"), "manual fetch must not prune deleted tracking refs");
  assert.ok(!snapshot.refs.some(ref => ref.fullName === "refs/tags/team-tag"), "explicit no-tags must override configured tagOpt");
  assert.equal((await runGit(root, ["rev-parse", "refs/heads/protected"])).trim(), initial);

  // A custom mapping must never turn this fetch into a local branch update.
  await runGit(root, ["config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*"]);
  assert.equal((await repo.fetchTeam("origin")).changedBranches, 0);
  assert.equal((await runGit(root, ["rev-parse", "refs/heads/protected"])).trim(), initial);
  assert.deepEqual(await scene(root), before);
  const explicit = await repo.snapshot(100, "all", "refs/remotes/origin/main");
  assert.equal(explicit.comparisonRef, "refs/remotes/origin/main");
  assert.equal(explicit.team.comparison.behind, 1);
  await assert.rejects(repo.snapshot(100, "all", "refs/remotes/origin/missing"), /对比分支/);

  const reviewHash = await commit(peer, "review.txt", "pending Gerrit review\n", "Bob pending patch set");
  await runGit(peer, ["push", "origin", "HEAD:refs/changes/45/12345/2"]);
  await repo.fetchTeam("origin");
  assert.ok(!(await repo.history()).some(item => item.hash === reviewHash), "branch fetch must not silently fetch every review");
  const review = await repo.fetchReview("origin", "12345/2");
  assert.equal(review.hash, reviewHash); assert.equal(review.ref, "refs/git-workspace-reviews/origin/12345/2");
  assert.equal((await repo.refs()).find(item => item.fullName === review.ref).kind, "review");
  assert.equal((await repo.history(100, review.ref))[0].hash, reviewHash);
  assert.ok((await repo.history()).some(item => item.hash === reviewHash));
  assert.match((await repo.diff({ scope: "commit", hash: reviewHash, path: "review.txt" })).patch, /\+pending Gerrit review/);
  assert.equal((await repo.snapshot(100, "all", review.ref)).team.comparison.behind, 2);
  assert.deepEqual(await scene(root), before);
  assert.deepEqual(await repo.checkpoints(), []);
  await assert.rejects(repo.fetchReview("origin", "12345/2", initial), /不一致/);
  assert.equal((await runGit(root, ["rev-parse", review.ref])).trim(), reviewHash);
  assert.equal((await runGit(root, ["for-each-ref", "--format=%(refname)", "refs/git-workspace-studio-fetch/"])).trim(), "");

  const refsBeforeErrors = await repo.refs();
  await assert.rejects(repo.fetchReview("origin", "12345/3"));
  await assert.rejects(repo.fetchReview("origin", "--all"));
  await assert.rejects(repo.fetchTeam("--all"), /远程/);
  await assert.rejects(repo.fetchTeam("missing"), /远程/);
  assert.deepEqual(await repo.refs(), refsBeforeErrors);
  await runGit(root, ["config", "remote.origin.url", path.join(base, "nonexistent.git")]);
  await assert.rejects(repo.fetchTeam("origin"));
  assert.deepEqual(await scene(root), before);
  assert.deepEqual(await repo.refs(), refsBeforeErrors);
  await assert.rejects(fs.stat(path.join(repo.commonDir, "git-workspace-studio/operation.lock")), { code: "ENOENT" });
});
