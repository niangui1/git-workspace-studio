export function parseReviewRef(value: string): { source: string; change: string; patchSet: string } {
  const text = value.trim();
  const full = text.match(/^refs\/changes\/(\d{2})\/([1-9]\d{0,11})\/([1-9]\d{0,8})$/);
  const short = text.match(/^([1-9]\d{0,11})\/([1-9]\d{0,8})$/);
  if (!full && !short) throw new Error("请输入 Gerrit 的完整 refs/changes/… 引用，或 审核编号/patch-set编号，例如 12345/2。请勿粘贴整条 shell 命令。");
  const change = full ? full[2] : short![1]; const patchSet = full ? full[3] : short![2];
  const suffix = change.slice(-2).padStart(2, "0");
  if (full && full[1] !== suffix) throw new Error("Gerrit 引用前缀应等于审核编号的末两位。");
  return { source: "refs/changes/" + suffix + "/" + change + "/" + patchSet, change, patchSet };
}
