const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("../media/rpc.js");

function fixture(options = {}) {
  const timers = new Map(), sent = [], slow = []; let next = 0;
  const client = new Client({ clientId: "test-client-123", send: message => sent.push(message), onSlow: message => slow.push(message),
    setTimer: callback => { timers.set(++next, callback); return next; }, clearTimer: id => timers.delete(id), ...options });
  return { client, timers, sent, slow, expire: () => { for (const [id, callback] of [...timers]) { timers.delete(id); callback(); } },
    response: (request, value, error) => ({ type: "response", clientId: request.clientId, requestId: request.requestId, value, error }) };
}

test("read timeout releases pending requests and ignores late responses", async () => {
  const f = fixture(); const promise = f.client.request("detail", { hash: "a" });
  const rejected = assert.rejects(promise, /长时间未返回/); f.expire(); await rejected;
  assert.equal(f.client.pending.size, 0); assert.equal(f.timers.size, 0);
  assert.equal(f.client.accept(f.response(f.sent[0], { hash: "a" })), false);
});

test("slow mutations remain pending until their original result is reconciled, without replay", async () => {
  const f = fixture(); let settled = false;
  const promise = f.client.request("commit", { message: "work" }).then(value => { settled = true; return value; });
  f.expire(); await Promise.resolve();
  assert.equal(settled, false); assert.equal(f.client.pending.size, 1); assert.equal(f.slow.length, 1); assert.equal(f.sent.length, 1);
  assert.equal(f.client.accept(f.response(f.sent[0], { hash: "created-once" })), true);
  assert.deepEqual(await promise, { hash: "created-once" }); assert.equal(f.client.pending.size, 0);
  assert.equal(f.client.accept(f.response(f.sent[0], { hash: "duplicate" })), false);
});

test("session identity isolates identical request ids across webview reloads", async () => {
  const old = fixture(), next = fixture({ clientId: "next-client-456" });
  const oldRead = old.client.request("detail"), nextRead = next.client.request("detail");
  assert.equal(old.sent[0].requestId, next.sent[0].requestId);
  assert.equal(next.client.accept(old.response(old.sent[0], "stale")), false);
  old.client.accept(old.response(old.sent[0], "old")); next.client.accept(next.response(next.sent[0], "current"));
  assert.equal(await oldRead, "old"); assert.equal(await nextRead, "current");
  assert.equal(old.timers.size + next.timers.size, 0);
});

test("disposal and delivery errors settle promises and clear all timers", async () => {
  const f = fixture();
  const checks = [assert.rejects(f.client.request("stage"), /页面已关闭/), assert.rejects(f.client.request("diff"), /页面已关闭/)];
  f.client.dispose(); await Promise.all(checks);
  assert.equal(f.timers.size, 0); assert.equal(f.client.pending.size, 0);
  await assert.rejects(f.client.request("refresh"), /页面已关闭/);
  const failed = fixture({ send: () => { throw new Error("disconnected"); } });
  await assert.rejects(failed.client.request("stage"), /disconnected/);
  assert.equal(failed.client.pending.size, 0); assert.equal(failed.timers.size, 0);
});
