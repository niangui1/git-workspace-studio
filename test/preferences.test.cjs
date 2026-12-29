const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizePreferences, WorkspacePreferences } = require("../dist/preferences.js");

test("workspace preferences validate legacy data, preserve literal draft keys and isolate exact review directions", () => {
  const a = JSON.stringify(["repo", "range", "aaa", "bbb"]), b = JSON.stringify(["repo", "range", "bbb", "aaa"]);
  const result = normalizePreferences({ drafts: JSON.parse('{"__proto__":"literal draft","repo\\u0000main\\u0000":"中文草稿"}'), reviews: [
    { key: a, paths: ["a.ts", "a.ts", null, "bad\0name"] }, { key: b, paths: ["b.ts"] }, { key: "invalid", paths: ["secret"] }
  ], onboardingDismissed: true });
  assert.equal(result.state.drafts.__proto__, "literal draft"); assert.equal(result.state.drafts["repo\0main\0"], "中文草稿");
  assert.deepEqual(result.state.reviews, [{ key: a, paths: ["a.ts"] }, { key: b, paths: ["b.ts"] }]);
  assert.equal(result.pruned, true); assert.equal(result.state.onboardingDismissed, true);
  assert.equal(normalizePreferences(null).state.reviews.length, 0);
});

test("workspace preferences bound UTF-8 storage and keep recent drafts without truncating them", () => {
  const drafts = Object.fromEntries(Array.from({ length: 110 }, (_, n) => ["draft-" + n, "草".repeat(20000)]));
  const reviews = Array.from({ length: 220 }, (_, n) => ({ key: JSON.stringify(["repo", "commit", "", String(n)]), paths: Array.from({ length: 3001 }, (_, p) => "文件-" + p) }));
  const { state, pruned } = normalizePreferences({ drafts, reviews });
  assert.equal(pruned, true); assert.ok(Buffer.byteLength(JSON.stringify(state)) <= 2 * 1024 * 1024);
  assert.equal(state.drafts["draft-109"], "草".repeat(20000)); assert.equal(state.drafts["draft-0"], undefined);
  assert.ok(Object.keys(state.drafts).length <= 100); assert.ok(state.reviews.length <= 200);
});

test("writes are serialized, new panels wait for accepted writes, and a disk error permits retry", async () => {
  const values = new Map(), pending = [], events = [];
  const storage = { get: key => values.get(key), update: (key, value) => new Promise((resolve, reject) => { events.push(value.drafts.main); pending.push({ resolve: () => { values.set(key, value); resolve(); }, reject }); }) };
  const store = new WorkspacePreferences(storage);
  const first = store.save({ drafts: { main: "one" } });
  const next = store.save({ drafts: { main: "two" } });
  let readDone = false; const read = store.read().then(value => { readDone = true; return value; });
  await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(events, ["one"]); assert.equal(readDone, false);
  pending.shift().resolve(); await first; await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(events, ["one", "two"]);
  pending.shift().resolve(); await next; assert.equal((await read).state.drafts.main, "two");
  const failed = store.save({ drafts: { main: "three" } }); await new Promise(resolve => setImmediate(resolve)); pending.shift().reject(new Error("disk full"));
  await assert.rejects(failed, /disk full/); assert.equal((await store.read()).state.drafts.main, "two");
  const retry = store.save({ drafts: { main: "three" } }); await new Promise(resolve => setImmediate(resolve)); pending.shift().resolve(); await retry;
  assert.equal((await new WorkspacePreferences(storage).read()).state.drafts.main, "three");
});
