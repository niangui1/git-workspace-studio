(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.GwsRpc = factory();
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  const passiveCommands = ["bootstrap", "sync", "detail", "diff", "copyHash", "showLog", "savePreferences", "showGuide", "diagnostics", "copyDiagnostics"];
  class Client {
    constructor(options) {
      this.send = options.send;
      this.onSlow = options.onSlow || function () {};
      this.timeout = options.timeout || 30000;
      this.setTimer = options.setTimer || function (callback, delay) { return setTimeout(callback, delay); };
      this.clearTimer = options.clearTimer || function (timer) { clearTimeout(timer); };
      this.clientId = options.clientId || Array.from(crypto.getRandomValues(new Uint32Array(4)), function (part) { return part.toString(16); }).join("-");
      this.pending = new Map(); this.nextRequest = 0; this.disposed = false;
    }
    request(command, args) {
      if (this.disposed) return Promise.reject(new Error("页面已关闭，请重新打开提交工作室。"));
      const message = Object.assign({}, args || {}, { requestId: ++this.nextRequest, command: command, clientId: this.clientId });
      return new Promise((resolve, reject) => {
        const entry = { resolve: resolve, reject: reject, message: message };
        this.pending.set(message.requestId, entry);
        entry.timer = this.setTimer(() => {
          if (!this.pending.has(message.requestId)) return;
          if (passiveCommands.includes(command)) this.reject(message.requestId, new Error("读取请求长时间未返回，请使用本地刷新重试。"));
          else this.onSlow({ requestId: message.requestId, clientId: this.clientId, command: command });
        }, this.timeout);
        try { if (this.send(message) === false) throw new Error("消息未送达编辑器，请重新打开提交工作室。"); }
        catch (error) { this.reject(message.requestId, error); }
      });
    }
    accept(message) {
      if (!message || message.type !== "response" || message.clientId !== this.clientId) return false;
      const entry = this.pending.get(message.requestId);
      if (!entry) return false;
      this.pending.delete(message.requestId); this.clearTimer(entry.timer);
      if (message.error) entry.reject(new Error(message.error)); else entry.resolve(message.value);
      return true;
    }
    reject(requestId, error) {
      const entry = this.pending.get(requestId); if (!entry) return false;
      this.pending.delete(requestId); this.clearTimer(entry.timer); entry.reject(error); return true;
    }
    dispose() {
      this.disposed = true;
      for (const requestId of this.pending.keys()) this.reject(requestId, new Error("页面已关闭；重新打开后请核对操作结果。"));
    }
  }
  return { Client: Client };
});
