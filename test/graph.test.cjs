const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildGraph } = require("../media/graph.js");
function commit(hash, parents = []) { return { hash, parents }; }

test("linear histories use one lane and connect every parent", () => {
  const graph = buildGraph([commit("c", ["b"]), commit("b", ["a"]), commit("a")]);
  assert.deepEqual(graph.rows.map(row => row.lane), [0, 0, 0]);
  assert.deepEqual(graph.rows.map(row => row.incoming), [false, true, true]);
  assert.equal(graph.rows[2].edges.length, 0);
});
test("merge histories connect both parents without negative lanes", () => {
  const graph = buildGraph([commit("merge", ["main", "feature"]), commit("feature", ["base"]), commit("main", ["base"]), commit("base")]);
  assert.equal(graph.rows[0].merge, true); assert.equal(graph.rows[0].edges.length, 2);
  assert.ok(graph.rows.some(row => row.lane === 1));
  for (const row of graph.rows) for (const edge of row.edges) assert.ok(edge.from >= 0 && edge.to >= 0);
  assert.equal(graph.rows.at(-1).lane, 0);
});
test("octopus merges, disconnected roots and truncated histories remain renderable", () => {
  const commits = [commit("m", ["a", "b", "c"]), commit("a", ["root"]), commit("b", ["root"]), commit("c", ["root"]), commit("root"), commit("separate")];
  const graph = buildGraph(commits); assert.equal(graph.rows[0].edges.length, 3); assert.equal(graph.rows.length, 6);
  for (const row of graph.rows) for (const edge of row.edges) assert.ok(edge.to >= 0);
  assert.deepEqual(buildGraph([]).rows, []);
  assert.ok(buildGraph([commit("tip", ["not-loaded"])]).rows[0].edges[0].to >= 0);
});
