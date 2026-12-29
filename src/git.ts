import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ChangedFile, Checkpoint, Commit, CommitComparison, CommitDetail, CommitFile, DiffContent, DiffRequest, FetchRecord, FileHistory, GitRef, RepositoryStatus, ReviewMode, ReviewPreflight, Snapshot, TeamInfo, WorktreeOverview } from "./types";
import { prepareReviewMessage, reviewIds } from "./gerrit";
import { parseReviewRef } from "./team";
import { parseFileHistory, parseWorktrees } from "./history";
import { GitError, validatePath } from "./validation";
export { GitError, validatePath } from "./validation";

const HASH = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const MAX_OUTPUT = 24 * 1024 * 1024;
const RECOVERY_STATES = new Set(["preparing", "ready", "switched", "applying", "restored", "conflict", "failed"]);

export interface RunOptions { input?: string | Buffer; allowedCodes?: number[]; maxBytes?: number; timeout?: number }
export async function runGit(root: string, args: string[], options: RunOptions = {}): Promise<string> {
  return (await runGitBytes(root, args, options)).toString("utf8");
}

async function runGitBytes(root: string, args: string[], options: RunOptions = {}): Promise<Buffer> {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  Object.assign(env, { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true", LC_ALL: "C.UTF-8" });
  // Apply literal matching only to commands that take our file paths. Inheriting
  // this setting in stash's internal cleanup can leave Unicode files behind.
  if (["add", "restore", "rm", "diff", "diff-tree", "show", "log"].includes(args[0])) env.GIT_LITERAL_PATHSPECS = "1";
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["--no-pager", "-c", "core.quotepath=false", "-c", "color.ui=false", ...args], {
      cwd: root, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    const output: Buffer[] = []; const errors: Buffer[] = [];
    let size = 0; let aborted: Error | undefined;
    const timer = setTimeout(() => { aborted = new GitError("Git 操作超时。请检查 Git 进程、提交钩子或签名程序，再刷新确认实际结果。"); child.kill(); }, options.timeout ?? 120_000);
    const collect = (list: Buffer[], chunk: Buffer) => {
      size += chunk.length;
      if (size > (options.maxBytes ?? MAX_OUTPUT)) { aborted = new GitError("Git 输出过大，请缩小历史范围或使用编辑器查看此文件。"); child.kill(); }
      else list.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => collect(output, chunk));
    child.stderr.on("data", (chunk: Buffer) => collect(errors, chunk));
    child.stdin.on("error", () => { /* Git may close stdin before consuming it on an error. */ });
    child.on("error", error => { clearTimeout(timer); reject(new GitError(error.message.includes("ENOENT") ? "未找到 Git，请先安装 Git 并重新启动编辑器。" : error.message)); });
    child.on("close", code => {
      clearTimeout(timer);
      if (aborted) return reject(aborted);
      if (code !== 0 && !options.allowedCodes?.includes(code ?? 1)) return reject(new GitError(Buffer.concat(errors).toString("utf8").trim() || "Git 命令执行失败。", code ?? 1));
      resolve(Buffer.concat(output));
    });
    child.stdin.end(options.input);
  });
}

export function parseStatus(raw: string): ChangedFile[] {
  const tokens = raw.split("\0"); const files: ChangedFile[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]; if (!entry) continue;
    const index = entry[0], worktree = entry[1], name = entry.slice(3);
    const originalPath = /[RC]/.test(index + worktree) ? tokens[++i] : undefined;
    validatePath(name); if (originalPath) validatePath(originalPath);
    const pair = index + worktree;
    files.push({ path: name, originalPath, index, worktree, staged: index !== " " && index !== "?" && index !== "!", unstaged: worktree !== " " && worktree !== "!", conflict: ["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(pair) });
  }
  return files;
}

export function parseLog(raw: string): Commit[] {
  if (!raw) return [];
  const values = raw.replace(/\0$/, "").split("\0"); const commits: Commit[] = [];
  for (let i = 0; i + 5 < values.length; i += 6) {
    const [hash, parents, author, date, subject, refs] = values.slice(i, i + 6);
    if (!HASH.test(hash)) throw new GitError("无法解析提交历史。");
    commits.push({ hash, parents: parents ? parents.split(" ") : [], author, date, subject, refs: refs.trim() ? refs.trim().split(", ") : [] });
  }
  return commits;
}

function parseFiles(raw: string): CommitFile[] {
  const tokens = raw.split("\0"); const files: CommitFile[] = [];
  for (let i = 0; i < tokens.length && tokens[i];) {
    const status = tokens[i++]; const first = tokens[i++];
    if (!first) throw new GitError("无法解析提交文件。");
    if (/^[RC]/.test(status)) {
      const next = tokens[i++]; if (!next) throw new GitError("无法解析重命名文件。");
      validatePath(first); validatePath(next); files.push({ status: status[0], path: next, originalPath: first });
    } else { validatePath(first); files.push({ status: status[0], path: first }); }
  }
  return files;
}

function parseNumstat(raw: string): Map<string, { additions: number | null; deletions: number | null }> {
  const tokens = raw.split("\0");
  const stats = new Map<string, { additions: number | null; deletions: number | null }>();
  for (let i = 0; i < tokens.length && tokens[i]; i++) {
    const line = tokens[i]; const firstTab = line.indexOf("\t"); const secondTab = line.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0) throw new GitError("无法解析文件变更行数。");
    const added = line.slice(0, firstTab), deleted = line.slice(firstTab + 1, secondTab);
    let name = line.slice(secondTab + 1);
    if (!name) { i++; name = tokens[++i]; }
    validatePath(name);
    stats.set(name, { additions: added === "-" ? null : Number(added), deletions: deleted === "-" ? null : Number(deleted) });
  }
  return stats;
}

export class GitRepository {
  private readonly details = new Map<string, Promise<CommitDetail>>();
  private readonly comparisons = new Map<string, Promise<CommitComparison>>();
  private readonly commitWarnings = new Map<string, string>();
  private constructor(public readonly root: string, public readonly commonDir: string, private readonly gitDir: string) {}

  static async open(directory: string): Promise<GitRepository> {
    const root = (await runGit(directory, ["rev-parse", "--show-toplevel"])).trim();
    const [common, git] = await Promise.all([
      runGit(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      runGit(root, ["rev-parse", "--absolute-git-dir"]),
    ]);
    return new GitRepository(await fs.realpath(root), common.trim(), git.trim());
  }

  private async optionalRef(ref: string): Promise<string | null> {
    try { return (await runGit(this.root, ["rev-parse", "--verify", "--quiet", ref])).trim() || null; }
    catch (error) { if (error instanceof GitError && error.code === 1) return null; throw error; }
  }

  private async assertCommit(hash: string): Promise<void> {
    if (!HASH.test(hash)) throw new GitError("请选择有效的完整提交编号。");
    await runGit(this.root, ["cat-file", "-e", hash + "^{commit}"]);
  }

  async status(): Promise<RepositoryStatus> {
    const [raw, head, branch, operation] = await Promise.all([
      runGit(this.root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]),
      this.optionalRef("HEAD"),
      runGit(this.root, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowedCodes: [1] }),
      this.operation(),
    ]);
    const files = parseStatus(raw);
    if (files.length) {
      const entries = (await runGit(this.root, ["ls-files", "--stage", "-z"])).split("\0");
      const submodules = new Set(entries.filter(entry => entry.startsWith("160000 ")).map(entry => entry.slice(entry.indexOf("\t") + 1)));
      for (const file of files) file.submodule = submodules.has(file.path);
    }
    return { branch: branch.trim() || null, head, files, operation };
  }

  private async operation(): Promise<string | null> {
    const checks = [["MERGE_HEAD", "合并"], ["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"], ["rebase-merge", "rebase"], ["rebase-apply", "rebase / am"], ["BISECT_LOG", "bisect"]];
    const exists = await Promise.all(checks.map(async ([name, label]) => {
      try { await fs.stat(path.join(this.gitDir, name)); return label; } catch { return null; }
    }));
    return exists.find(Boolean) ?? null;
  }

  async refs(): Promise<GitRef[]> {
    const raw = await runGit(this.root, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", "refs/heads/", "refs/remotes/", "refs/tags/", "refs/git-workspace-reviews/"]);
    return raw.split("\n").filter(Boolean).flatMap(line => {
      const [fullName, hash, symref] = line.replace(/\r$/, "").split("\0"); if (symref) return [];
      const kind = fullName.startsWith("refs/heads/") ? "branch" : fullName.startsWith("refs/remotes/") ? "remote" : fullName.startsWith("refs/git-workspace-reviews/") ? "review" : "tag";
      return [{ fullName, hash, name: fullName.replace(/^refs\/(heads|remotes|tags|git-workspace-reviews)\//, ""), kind }];
    });
  }

  async resolveRef(fullName: string): Promise<string> {
    if (!(await this.refs()).some(ref => ref.fullName === fullName)) throw new GitError("所选基线分支已不存在，请刷新后重选。");
    return (await runGit(this.root, ["rev-parse", "--verify", fullName + "^{commit}"])).trim();
  }

  async history(limit = 150, historyRef = "all", knownRefs?: GitRef[], knownHead?: string | null): Promise<Commit[]> {
    limit = Math.max(1, Math.min(3001, Math.floor(limit)));
    const refs = knownRefs ?? await this.refs(); const head = knownHead === undefined ? await this.optionalRef("HEAD") : knownHead;
    if (historyRef !== "all" && historyRef !== "HEAD" && !refs.some(ref => ref.fullName === historyRef)) throw new GitError("分支或标签已不存在，请刷新后重选。");
    if (!head && refs.length === 0) return [];
    // Use revision selectors instead of expanding thousands of refs into a
    // Windows command line. Notes, recovery and transient refs are not history.
    const revision = historyRef === "all" ? ["--branches", "--remotes", "--tags", "--glob=refs/git-workspace-reviews/*", ...(head ? [head] : [])] : [historyRef === "HEAD" && head ? head : historyRef];
    // An unborn branch can coexist with other branches; do not pass an invalid HEAD.
    if (!head && historyRef === "HEAD") return [];
    return parseLog(await runGit(this.root, ["log", "--topo-order", "--date=iso-strict", "--decorate-refs-exclude=refs/git-workspace-studio/*", "--decorate-refs-exclude=refs/stash", "-z", "--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%D", "--max-count=" + limit, ...revision, "--"]));
  }

  async snapshot(limit: number, historyRef: string, comparisonRef = ""): Promise<Snapshot> {
    const [status, refs, checkpoints] = await Promise.all([this.status(), this.refs(), this.checkpoints()]);
    const commits = await this.history(limit + 1, historyRef, refs, status.head);
    const current = checkpoints.find(item => item.kind === "rework" && item.rework && !item.completedHash && item.newBranch === status.branch && item.rework.baseHash === status.head && !["restored", "preparing", "ready"].includes(item.state));
    const team = await this.teamInfo(status, refs, comparisonRef);
    return { root: this.root, name: path.basename(this.root), status, commits: commits.slice(0, limit), refs, checkpoints, historyRef, limit, hasMore: commits.length > limit, activeRework: current?.rework ? { id: current.id, ...current.rework } : null, team, comparisonRef };
  }

  async fileHistory(file: string, ref = "HEAD", limit = 100): Promise<FileHistory> {
    validatePath(file);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new GitError("文件历史每次最多读取 500 条。");
    let startHash: string | null;
    if (ref === "HEAD") startHash = await this.optionalRef("HEAD");
    else if (HASH.test(ref)) { await this.assertCommit(ref); startHash = ref; }
    else startHash = await this.resolveRef(ref);
    if (!startHash) return { root: this.root, path: file, ref, startHash, entries: [], limit, hasMore: false };
    const raw = await runGit(this.root, ["log", "--follow", "--find-renames", "--name-status", "--no-ext-diff", "--no-textconv", "-z", "--decorate-refs-exclude=refs/git-workspace-studio/*", "--decorate-refs-exclude=refs/stash", "--format=%x00%H%x00%P%x00%an%x00%aI%x00%s%x00%D%x00", "--max-count=" + (limit + 1), startHash, "--", file]);
    const entries = parseFileHistory(raw, file);
    return { root: this.root, path: file, ref, startHash, entries: entries.slice(0, limit), limit, hasMore: entries.length > limit };
  }

  async linkedWorktree(directory: string): Promise<GitRepository> {
    const items = parseWorktrees(await runGit(this.root, ["worktree", "list", "--porcelain", "-z"]));
    const key = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
    let requested: string;
    try { requested = key(await fs.realpath(directory)); }
    catch { throw new GitError("此目录不是当前仓库可打开的工作树，请刷新总览。"); }
    const candidates = await Promise.all(items.map(async item => {
      if (item.bare || item.prunable) return undefined;
      try { return key(await fs.realpath(item.path)) === requested ? item : undefined; }
      catch { return undefined; }
    }));
    const item = candidates.find(Boolean);
    if (!item || item.bare || item.prunable) throw new GitError("此目录不是当前仓库可打开的工作树，请刷新总览。");
    const repository = await GitRepository.open(item.path);
    if (key(await fs.realpath(repository.commonDir)) !== key(await fs.realpath(this.commonDir))) throw new GitError("工作树已属于另一个仓库，请刷新后重试。");
    return repository;
  }

  async worktrees(): Promise<WorktreeOverview> {
    const all = parseWorktrees(await runGit(this.root, ["worktree", "list", "--porcelain", "-z"]));
    const items = all.slice(0, 50); let next = 0;
    const key = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
    const common = key(await fs.realpath(this.commonDir));
    await Promise.all(Array.from({ length: Math.min(3, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++];
        if (item.bare || item.prunable) continue;
        try {
          item.current = key(await fs.realpath(item.path)) === key(this.root);
          const repository = item.current ? this : await GitRepository.open(item.path);
          if (key(await fs.realpath(repository.commonDir)) !== common) throw new GitError("目录已属于其他仓库");
          const status = await repository.status(); item.head = status.head; item.branch = status.branch ? "refs/heads/" + status.branch : null;
          item.files = status.files.length; item.staged = status.files.filter(file => file.staged).length; item.conflicts = status.files.filter(file => file.conflict).length;
        } catch (error) { item.error = error instanceof Error ? error.message : "无法读取此工作树"; }
      }
    }));
    return { root: this.root, items, total: all.length, limited: all.length > items.length, checkedAt: new Date().toISOString() };
  }

  async remotes(): Promise<string[]> {
    return (await runGit(this.root, ["remote"])).split(/\r?\n/).filter(Boolean);
  }

  private async requireRemote(remote: string): Promise<void> {
    if (!remote || remote.startsWith("-") || remote.includes("\0") || !(await this.remotes()).includes(remote)) throw new GitError("请选择仓库已配置的远程名称。");
    await runGit(this.root, ["check-ref-format", "refs/remotes/" + remote + "/placeholder"]);
  }

  async fetchTeam(remote: string): Promise<FetchRecord> {
    return this.withMutation(async () => {
      await this.requireRemote(remote);
      const before = new Map((await this.refs()).filter(ref => ref.fullName.startsWith("refs/remotes/" + remote + "/")).map(ref => [ref.fullName, ref.hash]));
      // Explicit destinations and an empty refmap prevent custom remote.fetch
      // configuration from moving local branches or touching recovery refs.
      await runGit(this.root, ["fetch", "--atomic", "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-write-fetch-head", "--refmap=", "--", remote, "+refs/heads/*:refs/remotes/" + remote + "/*"]);
      const after = (await this.refs()).filter(ref => ref.fullName.startsWith("refs/remotes/" + remote + "/"));
      const record: FetchRecord = { remote, at: new Date().toISOString(), changedBranches: after.filter(ref => before.get(ref.fullName) !== ref.hash).length };
      await fs.writeFile(path.join(this.recoveryDir, "team-fetch.json"), JSON.stringify(record, null, 2));
      return record;
    });
  }

  async fetchReview(remote: string, input: string, expectedHash?: string): Promise<{ hash: string; ref: string; change: string; patchSet: string }> {
    return this.withMutation(async () => {
      await this.requireRemote(remote); const review = parseReviewRef(input);
      const ref = "refs/git-workspace-reviews/" + remote + "/" + review.change + "/" + review.patchSet;
      await runGit(this.root, ["check-ref-format", ref]);
      if (expectedHash && !HASH.test(expectedHash)) throw new GitError("Gerrit 返回的提交编号无效。");
      const temporary = "refs/git-workspace-studio-fetch/" + randomUUID();
      try {
        await runGit(this.root, ["fetch", "--atomic", "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-write-fetch-head", "--refmap=", "--", remote, review.source + ":" + temporary]);
        const hash = (await runGit(this.root, ["rev-parse", "--verify", temporary + "^{commit}"])).trim();
        if (expectedHash && hash !== expectedHash) throw new GitError("此 remote 的 patch set 与 Gerrit 审核不一致，请核对项目和远程地址。");
        const existing = await this.optionalRef(ref);
        if (existing && existing !== hash) throw new GitError("这个 patch set 已保存为不同提交，已保留原引用。请核对远程仓库。");
        await runGit(this.root, ["update-ref", ref, hash, existing ?? "0".repeat(hash.length)]);
        return { hash, ref, change: review.change, patchSet: review.patchSet };
      } finally { await runGit(this.root, ["update-ref", "-d", temporary]).catch(() => {}); }
    });
  }

  private async teamInfo(status: RepositoryStatus, refs: GitRef[], comparisonRef: string): Promise<TeamInfo> {
    const [remotes, upstreamRaw, lastFetch] = await Promise.all([
      this.remotes(),
      status.branch ? runGit(this.root, ["for-each-ref", "--format=%(upstream)", "refs/heads/" + status.branch]) : Promise.resolve(""),
      this.lastFetch(),
    ]);
    const upstream = upstreamRaw.trim() || null;
    const ref = comparisonRef || upstream;
    const comparison: TeamInfo["comparison"] = { ref: ref && refs.some(item => item.fullName === ref) ? ref : null, ahead: null, behind: null, localOnly: [], otherOnly: [], limited: false };
    if (comparisonRef && !comparison.ref) throw new GitError("对比分支已不存在，请刷新后重选。");
    if (status.head && comparison.ref) {
      const target = refs.find(item => item.fullName === comparison.ref)!;
      const range = status.head + "..." + target.hash;
      const [counts, localRaw, otherRaw] = await Promise.all([
        runGit(this.root, ["rev-list", "--left-right", "--count", range, "--"]),
        runGit(this.root, ["rev-list", "--left-only", "--max-count=3001", range, "--"]),
        runGit(this.root, ["rev-list", "--right-only", "--max-count=3001", range, "--"]),
      ]);
      const [ahead, behind] = counts.trim().split(/\s+/).map(Number);
      comparison.ahead = ahead; comparison.behind = behind;
      comparison.localOnly = localRaw.trim().split(/\r?\n/).filter(Boolean);
      comparison.otherOnly = otherRaw.trim().split(/\r?\n/).filter(Boolean);
      comparison.limited = comparison.localOnly.length > 3000 || comparison.otherOnly.length > 3000;
      comparison.localOnly = comparison.localOnly.slice(0, 3000); comparison.otherOnly = comparison.otherOnly.slice(0, 3000);
    }
    return { remotes, upstream, comparison, lastFetch };
  }

  private async lastFetch(): Promise<FetchRecord | null> {
    try {
      const record = JSON.parse(await fs.readFile(path.join(this.recoveryDir, "team-fetch.json"), "utf8")) as FetchRecord;
      return typeof record.remote === "string" && typeof record.at === "string" && Number.isFinite(Date.parse(record.at)) && Number.isInteger(record.changedBranches) ? record : null;
    } catch { return null; }
  }

  async detail(hash: string): Promise<CommitDetail> {
    if (!HASH.test(hash)) throw new GitError("请选择有效的完整提交编号。");
    let detail = this.details.get(hash);
    if (!detail) {
      detail = this.readDetail(hash); this.details.set(hash, detail);
      if (this.details.size > 64) this.details.delete(this.details.keys().next().value!);
      detail.catch(() => { if (this.details.get(hash) === detail) this.details.delete(hash); });
    }
    return detail;
  }

  private async readDetail(hash: string): Promise<CommitDetail> {
    await this.assertCommit(hash);
    const [commit] = parseLog(await runGit(this.root, ["show", "--no-patch", "--decorate-refs-exclude=refs/git-workspace-studio/*", "--decorate-refs-exclude=refs/stash", "--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%D", hash]));
    if (!commit) throw new GitError("找不到这个提交。");
    const base = commit.parents[0] ?? null;
    const [body, raw, numstat] = await Promise.all([
      runGit(this.root, ["show", "--no-patch", "--format=%B", hash]),
      runGit(this.root, base ? ["diff", "--no-ext-diff", "--no-textconv", "--name-status", "-z", "--find-renames", base, hash, "--"] : ["diff-tree", "--root", "--no-commit-id", "--name-status", "-r", "-z", "--find-renames", hash, "--"]),
      runGit(this.root, base ? ["diff", "--no-ext-diff", "--no-textconv", "--numstat", "-z", "--find-renames", base, hash, "--"] : ["diff-tree", "--root", "--no-commit-id", "--numstat", "-r", "-z", "--find-renames", hash, "--"]),
    ]);
    const stats = parseNumstat(numstat);
    return { commit, body: body.trimEnd(), files: parseFiles(raw).map(file => ({ ...file, ...stats.get(file.path) })), base };
  }

  async compare(from: string, to: string): Promise<CommitComparison> {
    if (!HASH.test(from) || !HASH.test(to)) throw new GitError("请选择两个有效的完整提交编号。");
    const key = from + ":" + to;
    let comparison = this.comparisons.get(key);
    if (!comparison) {
      comparison = this.readComparison(from, to); this.comparisons.set(key, comparison);
      if (this.comparisons.size > 32) this.comparisons.delete(this.comparisons.keys().next().value!);
      comparison.catch(() => { if (this.comparisons.get(key) === comparison) this.comparisons.delete(key); });
    }
    return comparison;
  }

  async preflight(target: string): Promise<ReviewPreflight> {
    const [status, targetHash] = await Promise.all([this.status(), this.resolveRef(target)]);
    if (!status.head) throw new GitError("当前分支还没有提交，请先创建提交再检查。");
    const [counts, bases, raw] = await Promise.all([
      runGit(this.root, ["rev-list", "--left-right", "--count", targetHash + "..." + status.head, "--"]),
      runGit(this.root, ["merge-base", "--all", targetHash, status.head], { allowedCodes: [1] }),
      runGit(this.root, ["log", "--reverse", "--topo-order", "--max-count=200", "-z", "--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%B", targetHash + ".." + status.head, "--"]),
    ]);
    const [behind, total] = counts.trim().split(/\s+/).map(Number);
    const values = raw.replace(/\0$/, "").split("\0");
    const commits: ReviewPreflight["commits"] = [];
    if (raw) for (let i = 0; i + 5 < values.length; i += 6) {
      const [hash, parents, author, date, subject, body] = values.slice(i, i + 6);
      if (!HASH.test(hash)) throw new GitError("无法解析提交检查结果。");
      const changeIds = reviewIds(body), issues: string[] = [];
      if (changeIds.length === 0) issues.push("缺少有效 Gerrit 审核标识");
      if (changeIds.length > 1) issues.push("包含多个 Gerrit 审核标识");
      const commit = { hash, parents: parents ? parents.split(" ") : [], author, date, subject, refs: [] };
      if (commit.parents.length > 1) issues.push("合并提交，请核对 Gerrit 项目策略");
      commits.push({ commit, changeIds, issues });
    }
    const ids = new Map<string, number>();
    for (const item of commits) for (const id of new Set(item.changeIds)) ids.set(id, (ids.get(id) ?? 0) + 1);
    for (const item of commits) if (item.changeIds.some(id => ids.get(id)! > 1)) item.issues.push("此检查范围内多个提交复用同一审核标识");
    return { root: this.root, branch: status.branch, head: status.head, target, targetHash, mergeBases: bases.trim().split(/\r?\n/).filter(Boolean), total, behind, dirty: status.files.length, operation: status.operation, limited: total > 200, commits: commits.slice(0, 200) };
  }

  private async readComparison(from: string, to: string): Promise<CommitComparison> {
    const [left, right] = await Promise.all([this.detail(from), this.detail(to)]);
    const [raw, numstat] = await Promise.all([
      runGit(this.root, ["diff", "--no-ext-diff", "--no-textconv", "--name-status", "-z", "--find-renames", from, to, "--"]),
      runGit(this.root, ["diff", "--no-ext-diff", "--no-textconv", "--numstat", "-z", "--find-renames", from, to, "--"]),
    ]);
    const stats = parseNumstat(numstat);
    return { from: left.commit, to: right.commit, files: parseFiles(raw).map(file => ({ ...file, ...stats.get(file.path) })) };
  }

  async diff(request: DiffRequest): Promise<DiffContent> {
    const descriptor = await this.diffDescriptor(request);
    const args = request.scope === "range" ? ["diff", request.base!, request.hash!] : request.scope === "commit"
      ? descriptor.base ? ["diff", descriptor.base, request.hash!] : ["show", "--format=", "--root", request.hash!]
      : request.scope === "staged" ? ["diff", "--cached"] : ["diff"];
    const paths = [request.path]; if (descriptor.originalPath) paths.push(descriptor.originalPath);
    if (request.scope === "working") {
      const file = (await this.status()).files.find(file => file.path === request.path);
      if (file?.index === "?") {
        // Read via lstat: an untracked symlink must not read a target outside the repo.
        const contents = await this.readWorkingFile(request.path);
        const binary = contents.includes("\0");
        return { title: request.path, patch: binary ? "二进制文件：请在编辑器中查看。" : "--- /dev/null\n+++ " + request.path + "\n" + contents.split("\n").map(line => "+" + line).join("\n"), binary };
      }
    }
    const patch = await runGit(this.root, [...args, "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "--", ...paths], { maxBytes: 4 * 1024 * 1024 });
    return { title: request.path, patch: patch || "此文件没有可显示的文本差异。", binary: /^(Binary files|GIT binary patch)/m.test(patch) };
  }

  async diffDescriptor(request: DiffRequest): Promise<{ base: string | null; originalPath?: string; deleted: boolean; added: boolean }> {
    validatePath(request.path);
    if (request.scope === "range") {
      const comparison = await this.compare(request.base ?? "", request.hash ?? "");
      const file = comparison.files.find(item => item.path === request.path);
      if (!file) throw new GitError("此文件不属于所选节点差异。");
      return { base: comparison.from.hash, originalPath: file.originalPath, deleted: file.status === "D", added: file.status === "A" };
    }
    if (request.scope === "commit") {
      if (!request.hash) throw new GitError("缺少提交编号。");
      const detail = await this.detail(request.hash); const file = detail.files.find(file => file.path === request.path);
      if (!file) throw new GitError("此文件不属于所选提交。");
      return { base: detail.base, originalPath: file.originalPath, deleted: file.status === "D", added: file.status === "A" };
    }
    const file = (await this.status()).files.find(file => file.path === request.path);
    if (!file || (request.scope === "staged" && !file.staged) || (request.scope === "working" && !file.unstaged)) throw new GitError("文件状态已变化，请刷新后重选。");
    return { base: await this.optionalRef("HEAD"), originalPath: request.scope === "staged" || /[RC]/.test(file.worktree) ? file.originalPath : undefined, deleted: (request.scope === "staged" ? file.index : file.worktree) === "D", added: (request.scope === "staged" ? file.index : file.worktree) === "A" || file.index === "?" };
  }

  async fileContent(ref: string, file: string): Promise<string> {
    validatePath(file);
    if (ref === "EMPTY") return "";
    if (ref !== "INDEX") await this.assertCommit(ref);
    try {
      const content = await runGit(this.root, ["show", "--no-ext-diff", "--no-textconv", (ref === "INDEX" ? ":" : ref + ":") + file], { maxBytes: 4 * 1024 * 1024 });
      return content.includes("\0") ? "[二进制文件：Git Workspace Studio 不显示二进制内容]" : content;
    } catch (error) { throw new GitError("无法读取 Git 中的文件：" + (error instanceof Error ? error.message : String(error))); }
  }

  private async readWorkingFile(file: string): Promise<string> {
    validatePath(file);
    const absolute = path.join(this.root, ...file.split("/"));
    const realParent = await fs.realpath(path.dirname(absolute));
    const relative = path.relative(this.root, realParent);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) throw new GitError("文件所在目录指向仓库以外。");
    const stat = await fs.lstat(absolute);
    if (stat.isSymbolicLink()) return fs.readlink(absolute);
    if (!stat.isFile()) return "[此路径不是普通文件]";
    if (stat.size > 4 * 1024 * 1024) throw new GitError("文件超过 4 MB，请在编辑器中查看。");
    return fs.readFile(absolute, "utf8");
  }

  async branchAvailable(branch: string): Promise<void> {
    if (!branch || branch.length > 200 || branch.startsWith("-") || branch.includes("\0")) throw new GitError("请输入有效的新分支名称。");
    try { if ((await runGit(this.root, ["check-ref-format", "--branch", branch])).trim() !== branch) throw new Error("Branch shorthand is not accepted"); }
    catch { throw new GitError("分支名格式无效。示例：work/fix-login。"); }
    if (await this.optionalRef("refs/heads/" + branch)) throw new GitError("该本地分支已存在，请换一个名称。");
  }

  private assertIdle(status: RepositoryStatus): void {
    if (status.operation) throw new GitError("仓库正在进行 " + status.operation + "，请先完成或中止该操作。");
    if (status.files.some(file => file.conflict)) throw new GitError("存在未解决的冲突，请先处理冲突。");
  }

  private get recoveryDir(): string { return path.join(this.commonDir, "git-workspace-studio"); }
  private get recoveryFile(): string { return path.join(this.recoveryDir, createHash("sha256").update(this.root).digest("hex").slice(0, 24) + ".json"); }

  async checkpoints(): Promise<Checkpoint[]> {
    try {
      const data: unknown = JSON.parse(await fs.readFile(this.recoveryFile, "utf8"));
      if (!Array.isArray(data) || !data.every(value => this.validCheckpoint(value))) throw new GitError("恢复记录格式损坏。已停止写入，以保留原始记录。");
      return (data as Checkpoint[]).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }

  private validCheckpoint(value: unknown): value is Checkpoint {
    if (!value || typeof value !== "object") return false;
    const c = value as Checkpoint;
    return typeof c.id === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(c.id) && c.root === this.root && typeof c.createdAt === "string" && typeof c.originalHead === "string" && HASH.test(c.originalHead)
      && typeof c.targetHash === "string" && HASH.test(c.targetHash) && (c.originalBranch === null || typeof c.originalBranch === "string")
      && (c.newBranch === null || typeof c.newBranch === "string") && (c.stashHash === null || (typeof c.stashHash === "string" && HASH.test(c.stashHash)))
      && RECOVERY_STATES.has(c.state) && ["continue", "return", "rework"].includes(c.kind)
      && (!c.rework || (HASH.test(c.rework.sourceHash) && HASH.test(c.rework.baseHash) && ["same-change", "new-change"].includes(c.rework.mode) && typeof c.rework.message === "string" && (c.rework.originalChangeId === null || /^I[0-9a-f]{40}$/i.test(c.rework.originalChangeId))))
      && (!c.completedHash || HASH.test(c.completedHash));
  }

  private async saveCheckpoint(checkpoint: Checkpoint): Promise<void> {
    const checkpoints = await this.checkpoints();
    const index = checkpoints.findIndex(item => item.id === checkpoint.id);
    if (index < 0) checkpoints.push(checkpoint); else checkpoints[index] = checkpoint;
    await fs.mkdir(this.recoveryDir, { recursive: true });
    const temporary = this.recoveryFile + "." + randomUUID() + ".tmp";
    await fs.writeFile(temporary, JSON.stringify(checkpoints, null, 2), { flag: "wx" });
    try { await fs.rename(temporary, this.recoveryFile); }
    catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
  }

  private async withMutation<T>(operation: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.recoveryDir, { recursive: true });
    const lock = path.join(this.recoveryDir, "operation.lock");
    let handle;
    try { handle = await fs.open(lock, "wx"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      throw new GitError("另一个 Git Workspace Studio 操作尚未结束。若编辑器曾异常退出，请确认没有 Git 操作后手动移除 " + lock);
    }
    try { await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString(), root: this.root })); return await operation(); }
    finally { await handle.close(); await fs.unlink(lock).catch(() => {}); }
  }

  private async capture(kind: Checkpoint["kind"], status: RepositoryStatus, targetHash: string, newBranch: string | null, saveDirty: boolean): Promise<Checkpoint> {
    this.assertIdle(status);
    if (!status.head) throw new GitError("仓库还没有提交，请先创建首次提交。");
    if (status.files.length && !saveDirty) throw new GitError("工作区有未提交的修改，请先保存现场。");
    if (status.files.some(file => file.submodule)) throw new GitError("子模块有修改。请先在子模块内保存并提交，再切换历史版本。");
    const checkpoint: Checkpoint = { id: Date.now() + "-" + randomUUID().slice(0, 8), root: this.root, createdAt: new Date().toISOString(), kind, originalHead: status.head, originalBranch: status.branch, targetHash, newBranch, stashHash: null, state: "preparing" };
    await runGit(this.root, ["update-ref", "refs/git-workspace-studio/" + checkpoint.id + "/head", status.head]);
    await this.saveCheckpoint(checkpoint);
    try {
      if (status.files.length) {
        const before = await this.optionalRef("refs/stash");
        let stashError: unknown;
        try { await runGit(this.root, ["stash", "push", "--include-untracked", "--message", "Git Workspace Studio " + checkpoint.id]); }
        catch (error) { stashError = error; }
        const after = await this.optionalRef("refs/stash");
        if (after && after !== before) {
          const subject = await runGit(this.root, ["show", "--no-patch", "--format=%s", after]);
          if (subject.includes("Git Workspace Studio " + checkpoint.id)) {
            checkpoint.stashHash = after;
            await runGit(this.root, ["update-ref", "refs/git-workspace-studio/" + checkpoint.id + "/stash", after]);
            await this.saveCheckpoint(checkpoint);
          }
        }
        if (stashError) throw stashError;
        if (!checkpoint.stashHash) throw new GitError("未确认修改已保存，因此没有切换。请检查工作区和 stash。");
      }
      const current = await this.status();
      if (current.files.length || current.head !== status.head || current.branch !== status.branch || current.operation) throw new GitError("保存现场后仓库仍有变化，已停止切换。修改备份已保留在恢复记录中。");
      checkpoint.state = "ready"; await this.saveCheckpoint(checkpoint); return checkpoint;
    } catch (error) {
      checkpoint.state = "failed"; checkpoint.error = error instanceof Error ? error.message : String(error);
      await this.saveCheckpoint(checkpoint); throw error;
    }
  }

  async continueFrom(hash: string, branch: string, saveDirty = false): Promise<Checkpoint> {
    return this.withMutation(async () => {
      await this.assertCommit(hash); await this.branchAvailable(branch);
      const checkpoint = await this.capture("continue", await this.status(), hash, branch, saveDirty);
      try {
        // The default checkout behavior can overwrite ignored files; explicitly forbid it.
        await runGit(this.root, ["switch", "--no-overwrite-ignore", "-c", branch, hash]);
        checkpoint.state = "switched"; await this.saveCheckpoint(checkpoint); return checkpoint;
      } catch (error) {
        checkpoint.state = "failed"; checkpoint.error = error instanceof Error ? error.message : String(error);
        await this.saveCheckpoint(checkpoint); throw error;
      }
    });
  }

  async reworkCommit(hash: string, branch: string, mode: ReviewMode, saveDirty = false, baseHash?: string): Promise<Checkpoint> {
    return this.withMutation(async () => {
      if (!["same-change", "new-change"].includes(mode)) throw new GitError("请选择继续原审核或新建审核。");
      const detail = await this.detail(hash);
      if (detail.commit.parents.length !== 1) throw new GitError("重新编辑到暂存区仅支持普通的单父提交。首次提交或合并提交请使用“回到此节点并修改”。");
      if (!detail.files.length) throw new GitError("这是空提交，没有可以放入暂存区的文件变更。");
      const ids = reviewIds(detail.body);
      if (ids.length > 1 || (mode === "same-change" && ids.length !== 1)) throw new GitError("继续原审核需要提交说明末尾有且只有一个有效 Change-Id 或 Gerrit Link 标识。");
      const parent = detail.commit.parents[0]; const base = baseHash ?? parent;
      await this.assertCommit(base); await this.branchAvailable(branch);
      if (base !== parent) {
        let alreadyIncluded = true;
        try { await runGit(this.root, ["merge-base", "--is-ancestor", hash, base]); }
        catch (error) { if (error instanceof GitError && error.code === 1) alreadyIncluded = false; else throw error; }
        if (alreadyIncluded) throw new GitError("所选基线已经包含这次提交。请选择原父提交或尚未包含该提交的正确目标分支。");
      }
      // Preserve original patch bytes, including binary files and non-UTF-8 text.
      const patch = base === parent ? null : await runGitBytes(this.root, ["diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", parent, hash, "--"]);
      const checkpoint = await this.capture("rework", await this.status(), hash, branch, saveDirty);
      checkpoint.rework = { sourceHash: hash, baseHash: base, mode, originalChangeId: ids[0] ?? null, message: prepareReviewMessage(detail.body, mode) };
      // The selected historical commit may not be reachable from the current branch.
      await runGit(this.root, ["update-ref", "refs/git-workspace-studio/" + checkpoint.id + "/source", hash]);
      await this.saveCheckpoint(checkpoint);
      try {
        await runGit(this.root, ["switch", "--no-overwrite-ignore", "-c", branch, patch ? base : hash]);
        const clean = await this.status();
        if (clean.branch !== branch || clean.head !== (patch ? base : hash) || clean.files.length || clean.operation) throw new GitError("新分支工作区出现额外变化，已停止重新编辑。请检查文件，现场备份已保留。");
        if (patch) {
          // git apply refuses existing untracked/ignored files, and leaves any
          // three-way conflicts visible for the user to resolve and stage.
          await runGit(this.root, ["apply", "--3way", "--index", "--whitespace=nowarn", "-"], { input: patch });
        } else {
          // Only this newly created branch moves; the source branch stays intact.
          await runGit(this.root, ["reset", "--soft", parent]);
        }
        const status = await this.status();
        if (status.branch !== branch || status.head !== base || status.files.some(file => file.conflict)) throw new GitError("重新编辑结果需要检查，请查看当前分支、暂存区和恢复记录。");
        checkpoint.state = "switched"; await this.saveCheckpoint(checkpoint); return checkpoint;
      } catch (error) {
        const status = await this.status();
        checkpoint.state = status.files.some(file => file.conflict) ? "conflict" : "failed";
        checkpoint.error = error instanceof Error ? error.message : String(error); await this.saveCheckpoint(checkpoint);
        throw new GitError("重新编辑未完全完成，已保留原提交和工作现场。请检查当前文件；若有冲突，解决后暂存再提交。\n" + checkpoint.error);
      }
    });
  }

  async restore(id: string, saveDirty = false): Promise<Checkpoint> {
    return this.withMutation(async () => {
      const checkpoint = (await this.checkpoints()).find(item => item.id === id);
      if (!checkpoint) throw new GitError("找不到这条恢复记录。");
      if (["restored", "applying"].includes(checkpoint.state) || (checkpoint.state === "conflict" && checkpoint.kind !== "rework")) throw new GitError("此记录已恢复或已开始应用修改。请检查当前工作区，避免重复应用；原始备份仍保留。");
      const status = await this.status(); this.assertIdle(status);
      if (checkpoint.originalBranch) {
        const tip = await this.optionalRef("refs/heads/" + checkpoint.originalBranch);
        if (tip !== checkpoint.originalHead) throw new GitError("原分支已移动或删除。为防止将旧修改应用到不同版本，请从备份提交 " + checkpoint.originalHead.slice(0, 12) + " 创建新分支后手动恢复 stash。");
      }
      await this.assertCommit(checkpoint.originalHead);
      const currentCheckpoint = await this.capture("return", status, checkpoint.originalHead, checkpoint.originalBranch, saveDirty);
      try {
        if (status.branch !== checkpoint.originalBranch || status.head !== checkpoint.originalHead) {
          await runGit(this.root, ["switch", "--no-overwrite-ignore", ...(checkpoint.originalBranch ? [checkpoint.originalBranch] : ["--detach", checkpoint.originalHead])]);
        }
        currentCheckpoint.state = "switched"; await this.saveCheckpoint(currentCheckpoint);
      } catch (error) {
        currentCheckpoint.state = "failed"; currentCheckpoint.error = error instanceof Error ? error.message : String(error);
        await this.saveCheckpoint(currentCheckpoint); throw error;
      }
      const target = await this.status();
      if (target.head !== checkpoint.originalHead || target.branch !== checkpoint.originalBranch || target.files.length || target.operation) throw new GitError("恢复目标发生变化，已停止应用旧修改。请检查当前分支与恢复记录，备份仍保留。");
      if (checkpoint.stashHash) {
        checkpoint.state = "applying"; await this.saveCheckpoint(checkpoint);
        try { await runGit(this.root, ["stash", "apply", "--index", checkpoint.stashHash]); }
        catch (error) {
          checkpoint.state = "conflict"; checkpoint.error = error instanceof Error ? error.message : String(error);
          await this.saveCheckpoint(checkpoint);
          throw new GitError("已返回原版本，应用修改时遇到问题。请在编辑器中处理当前文件；暂存/未暂存修改的原始备份仍然保留。\n" + checkpoint.error);
        }
      }
      checkpoint.state = "restored"; delete checkpoint.error;
      await this.saveCheckpoint(checkpoint); return checkpoint;
    });
  }

  async createWorktree(hash: string, branch: string, directory: string): Promise<void> {
    return this.withMutation(async () => {
      await this.assertCommit(hash); await this.branchAvailable(branch);
      const target = path.resolve(directory); const parent = await fs.realpath(path.dirname(target));
      const canonicalTarget = path.join(parent, path.basename(target)); const relative = path.relative(this.root, canonicalTarget);
      if (!relative || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))) throw new GitError("请把新工作树放在当前仓库目录之外。");
      try { await fs.lstat(target); throw new GitError("目标目录已存在，请选择一个新目录。"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      await runGit(this.root, ["worktree", "add", "-b", branch, "--", target, hash]);
    });
  }

  async stage(names: string[]): Promise<void> {
    return this.withMutation(async () => {
      const files = (await this.status()).files; const paths = new Set<string>();
      if (!names.length) throw new GitError("请选择要暂存的文件。");
      for (const name of names) {
        validatePath(name); const file = files.find(file => file.path === name);
        if (!file || !file.unstaged) throw new GitError("文件状态已变化，请刷新后重选。");
        paths.add(name); if (file.originalPath && /[RC]/.test(file.worktree)) paths.add(file.originalPath);
      }
      await runGit(this.root, ["add", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: [...paths].join("\0") + "\0" });
    });
  }

  async unstage(names: string[]): Promise<void> {
    return this.withMutation(async () => {
      const status = await this.status(); const paths = new Set<string>();
      if (!names.length) throw new GitError("请选择要取消暂存的文件。");
      for (const name of names) {
        validatePath(name); const file = status.files.find(file => file.path === name);
        if (!file || !file.staged) throw new GitError("文件状态已变化，请刷新后重选。");
        paths.add(name); if (file.originalPath) paths.add(file.originalPath);
      }
      if (status.head) await runGit(this.root, ["restore", "--staged", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: [...paths].join("\0") + "\0" });
      else await runGit(this.root, ["update-index", "--force-remove", "-z", "--stdin"], { input: [...paths].join("\0") + "\0" });
    });
  }

  async commit(message: string): Promise<string> {
    return this.withMutation(async () => {
      const status = await this.status(); this.assertIdle(status);
      if (!status.branch) throw new GitError("当前处于 detached HEAD，请先创建分支再提交。");
      if (!message.trim() || message.length > 20_000 || message.includes("\0")) throw new GitError("请填写提交说明（最多 20,000 字符）。");
      if (!status.files.some(file => file.staged)) throw new GitError("请先暂存需要提交的文件。");
      const rework = (await this.checkpoints()).find(item => item.kind === "rework" && item.rework && item.newBranch === status.branch && item.rework.baseHash === status.head && !item.completedHash && item.state !== "restored");
      if (rework?.rework) {
        const ids = reviewIds(message); const original = rework.rework.originalChangeId;
        if (ids.length > 1) throw new GitError("提交说明中存在多个 Gerrit 审核标识，请只保留一个。");
        if (rework.rework.mode === "same-change" && (ids.length !== 1 || ids[0] !== original)) throw new GitError("继续原审核时请保留原 Change-Id。若原审核已 abandon，推送前需在 Gerrit Restore Change。");
        if (rework.rework.mode === "new-change" && original && ids.includes(original)) throw new GitError("新建审核不能复用原 Change-Id，请删除它并让 commit-msg hook 生成新标识。");
        if (!ids.length) {
          const hook = (await runGit(this.root, ["rev-parse", "--path-format=absolute", "--git-path", "hooks/commit-msg"])).trim();
          try { const stat = await fs.stat(hook); if (!stat.isFile() || (process.platform !== "win32" && !(stat.mode & 0o111))) throw new Error("Hook unavailable"); }
          catch { throw new GitError("未找到可执行的 commit-msg hook。请先按你们 Gerrit 项目的要求安装 hook，或在提交说明末尾填写新的有效 Change-Id。"); }
        }
      }
      await runGit(this.root, ["commit", "--file=-"], { input: message.trim() + "\n" });
      const hash = await this.optionalRef("HEAD"); if (!hash) throw new GitError("无法确认提交结果，请刷新查看历史。");
      if (rework) {
        rework.completedHash = hash;
        try { await this.saveCheckpoint(rework); }
        catch { this.commitWarnings.set(hash, "本地提交 " + hash.slice(0, 8) + " 已创建，但恢复记录更新失败。请检查 Git 历史与恢复目录后再操作，无需重复提交。"); }
      }
      return hash;
    });
  }

  async reviewWarning(hash: string): Promise<string | null> {
    if (this.commitWarnings.has(hash)) return this.commitWarnings.get(hash)!;
    const checkpoint = (await this.checkpoints()).find(item => item.completedHash === hash && item.rework);
    if (!checkpoint?.rework) return null;
    await this.assertCommit(hash);
    const ids = reviewIds(await runGit(this.root, ["show", "--no-patch", "--format=%B", hash]));
    if (ids.length !== 1) return "本地提交 " + hash.slice(0, 8) + " 已创建，但提交说明没有唯一的有效 Gerrit 审核标识。请检查 commit-msg hook，并补齐提交说明后再上传。";
    const original = checkpoint.rework.originalChangeId;
    if (checkpoint.rework.mode === "same-change" && ids[0] !== original) return "本地提交已创建，但 hook 改变了原审核标识。请核对并恢复原 Change-Id 后再上传原审核。";
    if (checkpoint.rework.mode === "new-change" && ids[0] === original) return "本地提交已创建，但 hook 重新写入了原审核标识。请改用新的 Change-Id 后再上传新审核。";
    return null;
  }
}
