const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { GerritClient, normalizeGerritUrl, parseChange } = require("../dist/gerrit-client.js");
const hash = "a".repeat(40);
function change(extra = {}) { return { _number: 12345, project: "team/app", branch: "main", subject: "A team review", status: "NEW", change_id: "I" + hash, owner: { name: "Alice" }, current_revision: hash, revisions: { [hash]: { _number: 2, ref: "refs/changes/45/12345/2" } }, labels: { "Code-Review": { all: [{ value: 2 }] } }, ...extra }; }
async function server(t, handler) {
  const instance = http.createServer(handler); await new Promise(resolve => instance.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { instance.closeAllConnections(); instance.close(resolve); }));
  return "http://127.0.0.1:" + instance.address().port;
}

test("Gerrit connection validates endpoints and parses revision references without trusting clone commands", () => {
  assert.equal(normalizeGerritUrl(" https://gerrit.example.test/review/ "), "https://gerrit.example.test/review");
  for (const value of ["http://gerrit.example.test", "https://user:pass@example.test", "file:///tmp", "https://example.test/?token=x", "https://example.test/#/q"]) assert.throws(() => normalizeGerritUrl(value));
  const parsed = parseChange(change());
  assert.equal(parsed.revisions[0].ref, "refs/changes/45/12345/2"); assert.equal(parsed.labels[0].value, "+2");
  assert.throws(() => parseChange(change({ revisions: { [hash]: { _number: 2, ref: "refs/heads/main" } } })), /不一致/);
  assert.throws(() => new GerritClient({ url: "https://example.test", project: "app", username: "alice" }), /密码/);
  for (const votes of [[2, -1], [-1, 2], [0, -1, 2]]) assert.equal(parseChange(change({ labels: { "Code-Review": { all: votes.map(value => ({ value })) } } })).labels[0].value, "-1");
  assert.equal(parseChange(change({ labels: { Verified: { all: [{ value: null }, { value: "2" }] } } })).labels[0].value, "待评");
});

test("Gerrit REST handles XSSI, project-scoped queries, authentication, pagination and detail", async t => {
  const requests = [];
  const url = await server(t, (req, res) => { requests.push({ url: req.url, auth: req.headers.authorization }); res.setHeader("Content-Type", "application/json"); res.end(")]}'\n" + JSON.stringify(req.url.startsWith("/review/a/changes/12345/") ? change() : [change({ _more_changes: true })])); });
  const client = new GerritClient({ url: url + "/review", project: "team/app", username: "alice" }, "secret-http-password");
  const page = await client.changes("status:open owner:self", 50);
  assert.equal(page.more, true); assert.equal(page.next, 51); assert.equal(page.changes[0].owner, "Alice");
  assert.equal((await client.change(12345)).revisions[0].hash, hash);
  const query = new URL(requests[0].url, url).searchParams;
  assert.equal(query.get("q"), 'project:"team/app" (status:open owner:self)'); assert.equal(query.get("S"), "50");
  assert.ok(query.getAll("o").includes("ALL_REVISIONS"));
  assert.equal(requests[0].auth, "Basic " + Buffer.from("alice:secret-http-password").toString("base64"));
  assert.equal(client.changeUrl(12345, 2), url + "/review/c/team/app/+/12345/2");
});

test("Gerrit errors do not leak server responses or credentials and never follow redirects", async t => {
  let status = 401, body = "secret server response", count = 0;
  const url = await server(t, (req, res) => { count++; res.statusCode = status; if (status === 302) res.setHeader("Location", url + "/other"); res.end(body); });
  const client = new GerritClient({ url, project: "team/app", username: "" });
  await assert.rejects(client.changes(), error => /认证失败/.test(error.message) && !error.message.includes("secret"));
  status = 302; await assert.rejects(client.changes(), /无法连接/); assert.equal(count, 2);
  status = 200; body = "<html>login</html>"; await assert.rejects(client.changes(), /不是有效 JSON/);
  body = JSON.stringify([change({ project: "another-project" })]); await assert.rejects(client.changes(), /其他项目/);
  body = "x".repeat(8 * 1024 * 1024 + 1); await assert.rejects(client.changes(), /超过 8 MB/);
  await assert.rejects(client.changes("status:open", -1), /分页/);
  await assert.rejects(client.change(0), /审核编号/);
});
