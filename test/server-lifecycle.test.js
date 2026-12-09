"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { startServer } = require("../server-lifecycle");

test("启动服务绑定端口并在关闭信号时释放索引监听", (t) => {
  const calls = [];
  const handlers = {};
  const fakeServer = {
    listen(port, host, callback) {
      calls.push(["listen", port, host]);
      callback();
      return this;
    },
    close(callback) {
      calls.push(["close"]);
      callback();
    }
  };
  t.mock.method(console, "log", () => {});
  t.mock.method(process, "once", (signal, handler) => { handlers[signal] = handler; });
  t.mock.method(process, "exit", () => {});
  const server = startServer({
    createServer: () => fakeServer,
    closeDocumentIndexWatchers: () => calls.push(["watchers"]),
    port: 3123,
    host: "127.0.0.1",
    cliArgs: { docsDir: "docs" },
    resolveFromRoot: (value) => `root:${value}`
  });
  assert.equal(server, fakeServer);
  assert.deepEqual(calls[0], ["listen", 3123, "127.0.0.1"]);
  assert.ok(handlers.SIGINT);
  assert.ok(handlers.SIGTERM);
  handlers.SIGINT();
  assert.ok(calls.some(([name]) => name === "watchers"));
  assert.ok(calls.some(([name]) => name === "close"));
});
