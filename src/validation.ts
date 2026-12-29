import * as path from "node:path";

export class GitError extends Error {
  constructor(message: string, public readonly code: number = 1) { super(message); this.name = "GitError"; }
}

export function validatePath(value: string): void {
  if (!value || value.includes("\0") || value.includes("\\") || path.posix.isAbsolute(value) || /^[a-zA-Z]:/.test(value) || value.split("/").some(part => part === ".." || part === ".git" || part === "")) {
    throw new GitError("无效的仓库相对路径。");
  }
}
