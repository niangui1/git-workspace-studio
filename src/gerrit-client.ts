import { parseReviewRef } from "./team";

export interface GerritConnection { url: string; project: string; username: string }
export interface GerritRevision { hash: string; number: number; ref: string }
export interface GerritChange {
  number: number; changeId: string; subject: string; project: string; branch: string;
  status: string; owner: string; updated: string; insertions: number; deletions: number;
  currentRevision: string; revisions: GerritRevision[]; labels: { name: string; value: string }[];
}
export interface GerritPage { changes: GerritChange[]; more: boolean; next: number }

export function normalizeGerritUrl(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("请输入完整的 Gerrit HTTPS 地址。"); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) || url.username || url.password || url.search || url.hash) throw new Error("Gerrit 地址需使用 HTTPS，且不包含账号、查询参数或锚点。本机测试可使用 HTTP。");
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.href.replace(/\/$/, "");
}

function record(value: unknown): Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function string(value: unknown): string { return typeof value === "string" ? value : ""; }
function integer(value: unknown): number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0; }

export function parseChange(value: unknown): GerritChange {
  const change = record(value); const number = integer(change._number);
  if (!number || !string(change.project) || !string(change.branch) || !string(change.subject)) throw new Error("Gerrit 返回了无效的审核数据，请检查服务版本与访问权限。");
  const owner = record(change.owner), revisions: GerritRevision[] = [];
  for (const [hash, item] of Object.entries(record(change.revisions))) {
    if (!/^[a-f0-9]{40}$/.test(hash)) continue;
    const revision = record(item); const patchSet = integer(revision._number);
    if (!patchSet) continue;
    const expected = parseReviewRef(number + "/" + patchSet);
    // The ref is derived from the verified review/patch-set numbers. Server
    // supplied clone URLs and commands are never executed.
    if (revision.ref !== undefined && revision.ref !== expected.source) throw new Error("Gerrit patch set 引用与审核编号不一致。");
    revisions.push({ hash, number: patchSet, ref: expected.source });
  }
  revisions.sort((a, b) => b.number - a.number);
  const labels = Object.entries(record(change.labels)).map(([name, item]) => {
    const label = record(item);
    const all = Array.isArray(label.all) ? label.all.map(record).map(entry => entry.value).filter((value): value is number => typeof value === "number" && Number.isFinite(value)) : [];
    // Negative votes take precedence; the result must not depend on account order.
    const value = typeof label.value === "number" && Number.isFinite(label.value) ? label.value : all.length ? all.some(value => value < 0) ? Math.min(...all) : Math.max(...all) : null;
    return { name, value: label.rejected ? "拒绝" : label.approved ? "通过" : value === null || value === 0 ? "待评" : (value > 0 ? "+" : "") + value };
  });
  return { number, changeId: string(change.change_id), subject: string(change.subject), project: string(change.project), branch: string(change.branch), status: string(change.status), owner: string(owner.name) || string(owner.username) || string(owner.email) || "未知作者", updated: string(change.updated), insertions: integer(change.insertions), deletions: integer(change.deletions), currentRevision: string(change.current_revision), revisions, labels };
}

export class GerritClient {
  readonly connection: GerritConnection;
  constructor(connection: GerritConnection, private readonly password?: string) {
    this.connection = { ...connection, url: normalizeGerritUrl(connection.url), project: connection.project.trim() };
    if (!this.connection.project || this.connection.project.length > 500 || /[\r\n\0]/.test(this.connection.project)) throw new Error("请填写有效的 Gerrit 项目名称。");
    if (/[:\r\n\0]/.test(connection.username)) throw new Error("Gerrit HTTP 用户名格式无效。");
    if (connection.username && !password) throw new Error("此 Gerrit 连接尚未保存 HTTP 密码，请重新配置连接。");
  }

  changeUrl(number: number, patchSet?: number): string {
    if (!Number.isSafeInteger(number) || number < 1 || (patchSet !== undefined && (!Number.isSafeInteger(patchSet) || patchSet < 1))) throw new Error("审核编号无效。");
    return this.connection.url + "/c/" + this.connection.project.split("/").map(encodeURIComponent).join("/") + "/+/" + number + (patchSet ? "/" + patchSet : "");
  }

  async changes(query = "status:open", offset = 0): Promise<GerritPage> {
    if (typeof query !== "string" || query.length > 1000 || /[\r\n\0]/.test(query) || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) throw new Error("审核查询条件或分页参数无效。");
    const project = this.connection.project.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const params = new URLSearchParams({ q: 'project:"' + project + '" (' + (query.trim() || "status:open") + ")", n: "50", S: String(offset) });
    for (const option of ["DETAILED_ACCOUNTS", "LABELS", "ALL_REVISIONS"]) params.append("o", option);
    const data = await this.get("changes/?" + params.toString());
    if (!Array.isArray(data) || data.length > 50) throw new Error("Gerrit 审核列表格式无效。");
    const changes = data.map(parseChange);
    if (changes.some(change => change.project !== this.connection.project)) throw new Error("Gerrit 返回了其他项目的审核，请核对连接配置。");
    return { changes, more: data.length > 0 && record(data.at(-1))._more_changes === true, next: offset + data.length };
  }

  async change(number: number): Promise<GerritChange> {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error("审核编号无效。");
    const data = await this.get("changes/" + number + "/detail?o=ALL_REVISIONS&o=LABELS&o=DETAILED_ACCOUNTS");
    const change = parseChange(data);
    if (change.number !== number || change.project !== this.connection.project) throw new Error("所选审核不属于配置的项目。");
    return change;
  }

  private async get(endpoint: string): Promise<unknown> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.connection.username) headers.Authorization = "Basic " + Buffer.from(this.connection.username + ":" + this.password).toString("base64");
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(this.connection.url + (this.connection.username ? "/a/" : "/") + endpoint, { headers, redirect: "error", signal: controller.signal });
      if (!response.ok) {
        await response.body?.cancel();
        const message = response.status === 401 || response.status === 403 ? "Gerrit 认证失败或没有读取权限，请检查 HTTP 密码与项目权限。" : response.status === 404 ? "未找到 Gerrit 项目、审核或 REST 接口，请检查地址与项目名。" : "Gerrit 请求失败（HTTP " + response.status + "），请稍后重试。";
        throw new Error(message);
      }
      if (!response.body) throw new Error("Gerrit 没有返回审核数据。");
      const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
      while (true) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.byteLength; if (size > 8 * 1024 * 1024) { await reader.cancel(); throw new Error("审核数据超过 8 MB，请缩小查询范围。"); } chunks.push(chunk.value); }
      const text = Buffer.concat(chunks).toString("utf8").replace(/^\)\]\}'\r?\n/, "");
      try { return JSON.parse(text); } catch { throw new Error("Gerrit 返回的不是有效 JSON，请检查服务器地址与登录方式。"); }
    } catch (error) {
      if (controller.signal.aborted) throw new Error("Gerrit 请求超时，请检查网络后重试。");
      if (error instanceof TypeError) throw new Error("无法连接 Gerrit，请检查网络、HTTPS 证书和服务器地址。不会自动跟随登录页重定向。");
      throw error;
    } finally { clearTimeout(timer); }
  }
}
