(function (root) {
  "use strict";
  function buildGraph(commits) {
    let lanes = [];
    let width = 1;
    const rows = commits.map(function (commit) {
      const incoming = lanes.indexOf(commit.hash);
      let lane = incoming;
      if (lane < 0) { lane = lanes.length; lanes.push(commit.hash); }
      const before = lanes.slice();
      const after = before.slice();
      after.splice(lane, 1);
      (commit.parents || []).forEach(function (parent, index) {
        if (after.indexOf(parent) < 0) after.splice(Math.min(lane + index, after.length), 0, parent);
      });
      const edges = [];
      before.forEach(function (hash, index) {
        if (index !== lane) edges.push({ from: index, to: after.indexOf(hash), kind: "through", color: index % 6 });
      });
      (commit.parents || []).forEach(function (parent) { edges.push({ from: lane, to: after.indexOf(parent), kind: "parent", color: lane % 6 }); });
      width = Math.max(width, before.length, after.length);
      lanes = after;
      return { hash: commit.hash, lane: lane, incoming: incoming >= 0, merge: commit.parents.length > 1, edges: edges };
    });
    return { rows: rows, width: Math.max(68, width * 18 + 24) };
  }
  root.GwsGraph = { buildGraph: buildGraph };
  if (typeof module !== "undefined") module.exports = root.GwsGraph;
})(typeof window !== "undefined" ? window : globalThis);
