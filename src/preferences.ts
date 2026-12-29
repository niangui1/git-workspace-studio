import type { Memento } from "vscode";

export interface Preferences {
  schema: 1;
  drafts: Record<string, string>;
  reviews: { key: string; paths: string[] }[];
  onboardingDismissed: boolean;
}

const KEY = "studio.preferences.v1";
const MAX_BYTES = 2 * 1024 * 1024;

export function normalizePreferences(raw: unknown): { state: Preferences; pruned: boolean } {
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const state: Preferences = { schema: 1, drafts: Object.create(null), reviews: [], onboardingDismissed: value.onboardingDismissed === true };
  let pruned = false;
  if (value.drafts && typeof value.drafts === "object" && !Array.isArray(value.drafts)) {
    const entries = Object.entries(value.drafts);
    pruned = entries.length > 100;
    for (const [key, draft] of entries.slice(-100)) {
      if (key.length <= 12_288 && typeof draft === "string" && draft.length <= 20_000) state.drafts[key] = draft;
      else pruned = true;
    }
  }
  if (Array.isArray(value.reviews)) {
    pruned ||= value.reviews.length > 200;
    const contexts = new Map<string, string[]>();
    for (const entry of value.reviews.slice(-200)) {
      if (!entry || typeof entry.key !== "string" || entry.key.length > 12_288 || !Array.isArray(entry.paths)) { pruned = true; continue; }
      try {
        const parts: unknown = JSON.parse(entry.key);
        if (!Array.isArray(parts) || parts.length !== 4 || parts.some(part => typeof part !== "string") || !["commit", "range"].includes(parts[1] as string)) { pruned = true; continue; }
      } catch { pruned = true; continue; }
      const paths: string[] = [...new Set<string>(entry.paths.filter((file: unknown): file is string => typeof file === "string" && file.length <= 4096 && !file.includes("\0")))].slice(0, 3000);
      if (paths.length !== entry.paths.length) pruned = true;
      if (paths.length) contexts.set(entry.key, paths);
    }
    state.reviews = [...contexts].map(([key, paths]) => ({ key, paths }));
  }
  let bytes = Buffer.byteLength(JSON.stringify(state));
  while (bytes > MAX_BYTES && state.reviews.length) {
    const removed = state.reviews.shift()!; bytes -= Buffer.byteLength(JSON.stringify(removed)); pruned = true;
  }
  for (const key of Object.keys(state.drafts)) {
    if (bytes <= MAX_BYTES) break;
    bytes -= Buffer.byteLength(JSON.stringify(key)) + Buffer.byteLength(JSON.stringify(state.drafts[key])) + 2;
    delete state.drafts[key]; pruned = true;
  }
  return { state, pruned };
}

export class WorkspacePreferences {
  private tail: Promise<void> = Promise.resolve();
  constructor(private readonly storage: Pick<Memento, "get" | "update">) {}

  async read(): Promise<{ found: boolean; state: Preferences }> {
    await this.tail;
    const raw = this.storage.get<unknown>(KEY);
    return { found: raw !== undefined, state: normalizePreferences(raw).state };
  }

  save(raw: unknown): Promise<{ pruned: boolean }> {
    const { state, pruned } = normalizePreferences(raw);
    const task = this.tail.then(async () => { await this.storage.update(KEY, state); return { pruned }; });
    this.tail = task.then(() => {}, () => {});
    return task;
  }
}
