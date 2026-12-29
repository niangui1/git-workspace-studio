import { GitError, validatePath } from "./validation";
import type { FileHistoryEntry, WorktreeInfo } from "./types";

const HASH = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export function parseFileHistory(raw: string, initialPath: string): FileHistoryEntry[] {
  validatePath(initialPath);
  const tokens = raw.split("\0"), entries: FileHistoryEntry[] = []; let i = 0, trackedPath = initialPath;
  while (i < tokens.length) {
    if (!tokens[i]) { i++; continue; }
    const [hash, parents, author, date, subject, refs] = tokens.slice(i, i + 6); i += 6;
    if (!HASH.test(hash) || refs === undefined || (parents && parents.split(" ").some(parent => !HASH.test(parent)))) throw new GitError("无法解析文件历史。");
    const files: { path: string; originalPath?: string; status: string }[] = [];
    while (i < tokens.length) {
      if (!tokens[i]) { i++; continue; }
      if (HASH.test(tokens[i])) break;
      const status = tokens[i++].replace(/^\r?\n/, "");
      if (!/^[ACDMRTUXB][0-9]*$/.test(status)) throw new GitError("无法解析文件历史的变更类型。");
      const first = tokens[i++]; validatePath(first ?? "");
      if (/^[RC]/.test(status)) {
        const next = tokens[i++]; validatePath(next ?? ""); files.push({ path: next, originalPath: first, status: status[0] });
      } else files.push({ path: first, status: status[0] });
    }
    const file = files.find(item => item.path === trackedPath) ?? files.find(item => item.originalPath === trackedPath);
    entries.push({ commit: { hash, parents: parents ? parents.split(" ") : [], author, date, subject, refs: refs ? refs.split(", ") : [] }, path: file?.path ?? trackedPath, originalPath: file?.originalPath, status: file?.status ?? "M" });
    if (file?.status === "R" && file.originalPath) trackedPath = file.originalPath;
  }
  return entries;
}

export function parseWorktrees(raw: string): WorktreeInfo[] {
  const items: WorktreeInfo[] = []; let item: WorktreeInfo | undefined;
  for (const token of raw.split("\0")) {
    if (!token) { if (item) { items.push(item); item = undefined; } continue; }
    const space = token.indexOf(" "), key = space < 0 ? token : token.slice(0, space), value = space < 0 ? "" : token.slice(space + 1);
    if (key === "worktree") {
      if (item || !value) throw new GitError("无法解析工作树目录。");
      item = { path: value, head: null, branch: null, bare: false, detached: false, locked: null, prunable: null, current: false, files: null, staged: null, conflicts: null };
    } else {
      if (!item) throw new GitError("无法解析工作树信息。");
      if (key === "HEAD") { if (!HASH.test(value)) throw new GitError("工作树提交编号无效。"); item.head = /^0+$/.test(value) ? null : value; }
      else if (key === "branch") item.branch = value;
      else if (key === "bare") item.bare = true;
      else if (key === "detached") item.detached = true;
      else if (key === "locked") item.locked = value || "已锁定";
      else if (key === "prunable") item.prunable = value || "目录可能已失效";
    }
  }
  if (item) items.push(item);
  return items;
}
