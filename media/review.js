(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.GwsReview = factory();
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  function key(root, spec) { return JSON.stringify([root, spec.scope === "range" ? "range" : "commit", spec.scope === "range" ? spec.base : "", spec.hash]); }
  class Store {
    constructor(saved) {
      this.entries = new Map();
      if (Array.isArray(saved)) saved.slice(-200).forEach((entry) => {
        if (entry && typeof entry.key === "string" && Array.isArray(entry.paths)) this.entries.set(entry.key, new Set(entry.paths.filter(function (path) { return typeof path === "string" && path.length <= 4096; }).slice(0, 3000)));
      });
    }
    has(context, path) { return this.entries.has(context) && this.entries.get(context).has(path); }
    set(context, path, viewed) {
      const paths = this.entries.get(context) || new Set();
      if (viewed && paths.size < 3000) paths.add(path); else if (!viewed) paths.delete(path);
      this.entries.delete(context); if (paths.size) this.entries.set(context, paths);
      while (this.entries.size > 200) this.entries.delete(this.entries.keys().next().value);
    }
    count(context, files) { return files.filter((file) => this.has(context, file.path)).length; }
    clear(context) { this.entries.delete(context); }
    toJSON() { return Array.from(this.entries, function (entry) { return { key: entry[0], paths: Array.from(entry[1]) }; }); }
  }
  return { key: key, Store: Store };
});
