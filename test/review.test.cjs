const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Store, key } = require("../media/review.js");

test("viewed files are isolated by repository, exact commit, comparison endpoints and direction", () => {
  const store = new Store(); const original = key("repo", { scope: "range", base: "a", hash: "b" }); store.set(original, "file.txt", true);
  for (const other of [key("other", { scope: "range", base: "a", hash: "b" }), key("repo", { scope: "range", base: "a", hash: "c" }), key("repo", { scope: "range", base: "b", hash: "a" }), key("repo", { scope: "commit", hash: "b" })]) assert.equal(store.has(other, "file.txt"), false);
  const restored = new Store(JSON.parse(JSON.stringify(store.toJSON()))); assert.equal(restored.has(original, "file.txt"), true);
  assert.equal(restored.count(original, [{ path: "file.txt" }, { path: "another.txt" }]), 1); restored.clear(original); assert.equal(restored.has(original, "file.txt"), false);
});

test("viewed progress bounds saved contexts and tolerates malformed persisted data", () => {
  const store = new Store([null, { key: "valid", paths: [null, {}, "file.txt"] }, { key: 1, paths: [] }]); assert.equal(store.has("valid", "file.txt"), true);
  store.set("valid", "file.txt", false); assert.equal(store.toJSON().length, 0);
  for (let i = 0; i < 210; i++) store.set("context-" + i, "file.txt", true);
  assert.equal(store.toJSON().length, 200); assert.equal(store.has("context-0", "file.txt"), false); assert.equal(store.has("context-209", "file.txt"), true);
});
