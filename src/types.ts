export interface Commit {
  hash: string; parents: string[]; author: string; date: string; subject: string; refs: string[];
}
export interface ChangedFile {
  path: string; originalPath?: string; index: string; worktree: string;
  staged: boolean; unstaged: boolean; conflict: boolean; submodule?: boolean;
}
export interface CommitFile { path: string; originalPath?: string; status: string; additions?: number | null; deletions?: number | null }
export interface RepositoryStatus {
  branch: string | null; head: string | null; files: ChangedFile[]; operation: string | null;
}
export interface GitRef { name: string; fullName: string; hash: string; kind: "branch" | "remote" | "tag" | "review" }
export interface FetchRecord { remote: string; at: string; changedBranches: number }
export interface BranchComparison {
  ref: string | null; ahead: number | null; behind: number | null;
  localOnly: string[]; otherOnly: string[]; limited: boolean;
}
export interface TeamInfo { remotes: string[]; upstream: string | null; comparison: BranchComparison; lastFetch: FetchRecord | null }
export type CheckpointState = "preparing" | "ready" | "switched" | "applying" | "restored" | "conflict" | "failed";
export type ReviewMode = "same-change" | "new-change";
export interface ReworkInfo { id: string; sourceHash: string; baseHash: string; mode: ReviewMode; originalChangeId: string | null; message: string }
export interface Checkpoint {
  id: string; createdAt: string; root: string; kind: "continue" | "return" | "rework";
  originalHead: string; originalBranch: string | null; targetHash: string;
  newBranch: string | null; stashHash: string | null; state: CheckpointState; error?: string;
  rework?: Omit<ReworkInfo, "id">; completedHash?: string;
}
export interface Snapshot {
  root: string; name: string; status: RepositoryStatus; commits: Commit[];
  refs: GitRef[]; checkpoints: Checkpoint[]; historyRef: string; limit: number; hasMore: boolean;
  activeRework: ReworkInfo | null;
  team: TeamInfo; comparisonRef: string;
}
export interface CommitDetail { commit: Commit; body: string; files: CommitFile[]; base: string | null }
export interface CommitComparison { from: Commit; to: Commit; files: CommitFile[] }
export interface FileHistoryEntry { commit: Commit; path: string; originalPath?: string; status: string }
export interface FileHistory { root: string; path: string; ref: string; startHash: string | null; entries: FileHistoryEntry[]; limit: number; hasMore: boolean }
export interface WorktreeInfo {
  path: string; head: string | null; branch: string | null; bare: boolean; detached: boolean;
  locked: string | null; prunable: string | null; current: boolean; files: number | null; staged: number | null; conflicts: number | null; error?: string;
}
export interface WorktreeOverview { root: string; items: WorktreeInfo[]; total: number; limited: boolean; checkedAt: string }
export interface ReviewPreflight {
  root: string; branch: string | null; head: string; target: string; targetHash: string;
  mergeBases: string[]; total: number; behind: number; dirty: number; operation: string | null; limited: boolean;
  commits: { commit: Commit; changeIds: string[]; issues: string[] }[];
}
export type DiffScope = "commit" | "staged" | "working" | "range";
export interface DiffRequest { scope: DiffScope; path: string; hash?: string; base?: string }
export interface DiffContent { title: string; patch: string; binary: boolean }
