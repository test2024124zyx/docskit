"use strict";

const assert = require("node:assert/strict");
const EventEmitter = require("node:events");
const fs = require("node:fs");
const fsp = fs.promises;
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { Readable, Writable } = require("node:stream");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const { marked } = require("marked");

const server = require("../server");
const serverConfig = require("../server-config");
const serverIndex = require("../server-index");
const serverAssets = require("../server-assets");
const serverProxy = require("../server-proxy");
const serverExports = require("../server-exports");
const contentCheck = require("../content-check");
const staticBuild = require("../static-build");

function memoryResponse() {
  const chunks = [];
  const response = new Writable({ write(chunk, encoding, cb) { chunks.push(Buffer.from(chunk)); cb(); } });
  response.statusCode = 200;
  response.headers = {};
  response.writeHead = (status, headers = {}) => { response.statusCode = status; response.headers = headers; response.headersSent = true; return response; };
  response.body = () => Buffer.concat(chunks).toString("utf8");
  return response;
}

const ROOT_DIR = path.resolve(__dirname, "..");
const TEMPLATE = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");

async function withTempDir(callback) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "docskit-issue-be-"));
  try { return await callback(dir); }
  finally { await fsp.rm(dir, { recursive: true, force: true }); }
}

function makeDoc(docPath, extra = {}) {
  return {
    type: "file",
    path: docPath,
    title: extra.title || docPath,
    description: "",
    order: extra.order ?? Number.MAX_SAFE_INTEGER,
    icon: "",
    hidden: false,
    body: extra.body || `# ${extra.title || docPath}\n`,
    plainBody: extra.title || docPath,
    searchText: docPath,
    sections: [],
    termCounts: {},
    termLength: 0,
    updatedAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    createdAtMs: extra.createdAtMs ?? 1700000000000,
    cacheKey: `${docPath}:1`
  };
}

// ---------- Group 5: Backend Runtime, Config, Index, Proxy, Assets, HTTP, Exports ----------

test("#3: /readyz 与 /api/bootstrap、首页统一校验首页及导航上限，并支持热更新降级回退", async () => {
  await withTempDir(async (docsDir) => {
    // 1) 首次加载即配置缺失首页：/readyz=503，/api/bootstrap=422，/=422。
    const badHomeOpts = {
      loadConfig: async () => ({ config: serverConfig.mergeConfig({ home: "missing.md" }), docsDir, configStatus: { status: "ready" } }),
      getDocumentIndex: async () => ({ documents: [makeDoc("README.md")], directoryMetadata: new Map(), health: { status: "ready" } })
    };
    await assert.rejects(() => server.handleRequest({ method: "GET", url: "/readyz", headers: { host: "localhost" } }, memoryResponse(), badHomeOpts), (err) => err.statusCode === 503);
    await assert.rejects(() => server.handleRequest({ method: "GET", url: "/api/bootstrap", headers: { host: "localhost" } }, memoryResponse(), badHomeOpts), (err) => err.statusCode === 422);
    await assert.rejects(() => server.handleRequest({ method: "GET", url: "/", headers: { host: "localhost" } }, memoryResponse(), badHomeOpts), (err) => err.statusCode === 422);

    // 2) 首次加载同级 201 篇文档：/readyz=503，/api/bootstrap=422，/=422。
    const tooManyDocs = Array.from({ length: 201 }, (_, i) => makeDoc(`doc-${i}.md`));
    const badNavOpts = {
      loadConfig: async () => ({ config: serverConfig.mergeConfig({}), docsDir, configStatus: { status: "ready" } }),
      getDocumentIndex: async () => ({ documents: tooManyDocs, directoryMetadata: new Map(), health: { status: "ready" } })
    };
    await assert.rejects(() => server.handleRequest({ method: "GET", url: "/readyz", headers: { host: "localhost" } }, memoryResponse(), badNavOpts), (err) => err.statusCode === 503);
    await assert.rejects(() => server.handleRequest({ method: "GET", url: "/api/bootstrap", headers: { host: "localhost" } }, memoryResponse(), badNavOpts), (err) => err.statusCode === 422);
    await assert.rejects(() => server.handleRequest({ method: "GET", url: "/", headers: { host: "localhost" } }, memoryResponse(), badNavOpts), (err) => err.statusCode === 422);

    // 3) 已发布正常站点后热更新破坏首页：保留上一份有效快照，/readyz 返回 503 degraded，修复后恢复 200 ready。
    let currentConfig = serverConfig.mergeConfig({ home: "a.md" });
    const currentDocs = [makeDoc("a.md", { title: "有效首页" })];
    const sharedOpts = {
      loadConfig: async () => ({ config: currentConfig, docsDir, configStatus: { status: "ready" } }),
      getDocumentIndex: async () => ({ documents: currentDocs, directoryMetadata: new Map(), health: { status: "ready" } })
    };
    const r1 = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/readyz", headers: { host: "localhost" } }, r1, sharedOpts);
    assert.equal(r1.statusCode, 200);

    currentConfig = serverConfig.mergeConfig({ home: "missing-after-reload.md" });
    const r2 = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/readyz", headers: { host: "localhost" } }, r2, sharedOpts);
    assert.equal(r2.statusCode, 503);
    assert.equal(JSON.parse(r2.body()).status, "degraded");

    const boot = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/api/bootstrap", headers: { host: "localhost" } }, boot, sharedOpts);
    assert.equal(boot.statusCode, 200);
    assert.equal(JSON.parse(boot.body()).defaultPath, "a.md");

    const home = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/", headers: { host: "localhost" } }, home, sharedOpts);
    assert.equal(home.statusCode, 200);
    assert.match(home.body(), /有效首页/);

    currentConfig = serverConfig.mergeConfig({ home: "a.md" });
    const r3 = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/readyz", headers: { host: "localhost" } }, r3, sharedOpts);
    assert.equal(r3.statusCode, 200);
  });
});

test("#4: 配置校验异常、日志与内容检查诊断不回显原始配置值", async (t) => {
  await withTempDir(async (dir) => {
    const secret = "SYNTHETIC_PLACEHOLDER_TOKEN_987654";
    const warnings = [];
    t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")));

    assert.throws(
      () => serverConfig.mergeConfig({ api: { proxy: { allow: [`https://user:${secret}@api.example/path`] } } }),
      (err) => !err.message.includes(secret) && /不含路径/.test(err.message)
    );

    const cfgPath = path.join(dir, "docs.config.json");
    await fsp.writeFile(cfgPath, `{"site":{"title": "${secret}"`);
    await assert.rejects(
      () => serverConfig.readConfigFile(cfgPath),
      (err) => err.statusCode === 503 && !err.message.includes(secret) && !String(err.cause?.message || "").includes(secret)
    );
    assert.ok(warnings.length > 0);
    assert.equal(warnings.join("\n").includes(secret), false);

    const checked = await contentCheck.checkContent({ docsDir: dir, configPath: cfgPath });
    assert.ok(checked.errors.some((item) => item.code === "config-json"));
    assert.equal(JSON.stringify(checked.errors).includes(secret), false);
  });
});

test("#5: 在途扫描在状态淘汰或关闭后完成后不安装遗留监听器", async () => {
  let installed = 0;
  let closed = 0;
  const gates = new Map();
  const store = serverIndex.createDocumentIndexStore({
    watch() {
      installed += 1;
      const emitter = new EventEmitter();
      emitter.close = () => { closed += 1; };
      return emitter;
    },
    async scan(dir) {
      if (gates.has(dir)) await gates.get(dir).promise;
      return { documents: [], directories: new Set([dir]), directoryMetadata: new Map(), contentBytes: 0, connectSources: [], filesystemSignature: dir };
    }
  });
  const root1 = path.resolve("virtual-root-1");
  const gate = Promise.withResolvers();
  gates.set(root1, gate);
  const pending1 = store.getDocumentIndex(root1);
  // 加载另外 4 个根，触发 root1 状态被淘汰（MAX_INDEX_ROOTS=4）。
  for (let index = 2; index <= 5; index += 1) {
    await store.getDocumentIndex(path.resolve(`virtual-root-${index}`));
  }
  gate.resolve();
  await pending1;
  assert.equal(installed, 4, "被淘汰根的迟到扫描不得安装新监听器");
  store.closeDocumentIndexWatchers();
  assert.equal(closed, installed, "全部已安装监听器均须正确关闭");
});

test("#11: API 代理将 DNS 解析纳入端到端超时与客户端取消，不泄漏并发名额", async () => {
  // 1) DNS 挂起触发 504 端到端超时，迟到解析不会转发或引发未处理拒绝。
  let releaseDns;
  const req1 = new Readable({ read() { this.push(null); } });
  req1.method = "POST";
  req1.headers = {
    "x-docskit-target-url": "https://api.example.test/items",
    "x-docskit-target-method": "GET"
  };
  const res1 = memoryResponse();
  await serverProxy.handleProxyRequest(req1, res1, {
    settings: { timeoutMs: 30, maxRequestBytes: 1024, maxResponseBytes: 1024, maxConcurrent: 4, allowPrivateNetworks: false },
    allowedOrigins: new Set(["https://api.example.test"]),
    siteOrigin: "https://docs.test",
    lookup: () => new Promise((resolve) => { releaseDns = resolve; })
  });
  assert.equal(res1.statusCode, 504);
  assert.equal(serverProxy.getActiveProxyCount(), 0);
  releaseDns([{ address: "93.184.216.34" }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(serverProxy.getActiveProxyCount(), 0);

  // 2) DNS 解析期间客户端取消，立即退出并归还并发名额。
  const req2 = new Readable({ read() {} });
  req2.method = "POST";
  req2.headers = {
    "x-docskit-target-url": "https://api.example.test/cancel",
    "x-docskit-target-method": "GET"
  };
  const res2 = memoryResponse();
  let releaseCancelDns;
  const pending = serverProxy.handleProxyRequest(req2, res2, {
    settings: { timeoutMs: 5000, maxRequestBytes: 1024, maxResponseBytes: 1024, maxConcurrent: 4, allowPrivateNetworks: false },
    allowedOrigins: new Set(["https://api.example.test"]),
    siteOrigin: "https://docs.test",
    lookup: () => new Promise((resolve) => { releaseCancelDns = resolve; })
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(serverProxy.getActiveProxyCount(), 1);
  req2.emit("aborted");
  await pending;
  assert.equal(serverProxy.getActiveProxyCount(), 0);
  releaseCancelDns([{ address: "93.184.216.34" }]);
});

test("#12/#58/#60/#61: 内容强 ETag、大文件弱 ETag、日期型 If-Range、完整 If-None-Match 与 HEAD 忽略 Range", async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, "asset.txt");
    const fixedTime = new Date("2024-01-02T00:00:00.000Z");
    await fsp.writeFile(file, "0123456789");
    await fsp.utimes(file, fixedTime, fixedTime);

    const first = memoryResponse();
    await serverAssets.sendFile(first, file);
    const etag1 = first.headers.ETag;
    assert.ok(etag1.startsWith('"'), "小文件应生成强 ETag");

    // #60: 单项弱标记、列表与通配符均返回 304。
    for (const inm of [etag1, `W/${etag1}`, `"other,comma", ${etag1}`, "*"]) {
      const r = memoryResponse();
      await serverAssets.sendFile(r, file, { request: { method: "GET", headers: { "if-none-match": inm } } });
      assert.equal(r.statusCode, 304, inm);
    }

    // #61: HEAD 携带合法或越界 Range 均返回 200 与完整长度、无 Content-Range。
    for (const range of ["bytes=0-1", "bytes=999-1000"]) {
      const head = memoryResponse();
      await serverAssets.sendFile(head, file, { request: { method: "HEAD", headers: { range } } });
      assert.equal(head.statusCode, 200, range);
      assert.equal(head.headers["Content-Length"], 10);
      assert.equal(head.headers["Content-Range"], undefined);
      assert.equal(head.body(), "");
    }

    // #12: 等长内容替换且保留完全相同时间戳，ETag 变化且旧 If-None-Match / If-Range 均不误命中。
    await fsp.writeFile(file, "abcdefghij");
    await fsp.utimes(file, fixedTime, fixedTime);
    const cond = memoryResponse();
    await serverAssets.sendFile(cond, file, { request: { method: "GET", headers: { "if-none-match": etag1 } } });
    assert.equal(cond.statusCode, 200);
    assert.notEqual(cond.headers.ETag, etag1);
    assert.equal(cond.body(), "abcdefghij");

    const rangeOld = memoryResponse();
    await serverAssets.sendFile(rangeOld, file, { request: { method: "GET", headers: { range: "bytes=0-3", "if-range": etag1 } } });
    assert.equal(rangeOld.statusCode, 200);
    assert.equal(rangeOld.body(), "abcdefghij");

    // #12: 超过强 ETag 阈值的大文件返回弱 ETag，保守拒绝强 If-Range。
    const large = memoryResponse();
    await serverAssets.sendFile(large, file, { strongEtagMaxBytes: 4 });
    assert.ok(large.headers.ETag.startsWith('W/"'));
    const largeRange = memoryResponse();
    await serverAssets.sendFile(largeRange, file, {
      strongEtagMaxBytes: 4,
      request: { method: "GET", headers: { range: "bytes=0-3", "if-range": large.headers.ETag } }
    });
    assert.equal(largeRange.statusCode, 200);
  });
});

test("#33: 配置文件暂态读取错误在退避后自动重试并恢复，不要求文件签名变化", async (t) => {
  const cfgPath = path.resolve("virtual-transient-docs.config.json");
  let clock = 1000;
  let readCalls = 0;
  const origStat = fsp.stat;
  const origRead = fsp.readFile;
  t.mock.method(fsp, "stat", async (target, ...rest) => {
    if (target === cfgPath) return { dev: 1, ino: 2, size: 20, mtimeMs: 100, ctimeMs: 100 };
    return origStat.call(fsp, target, ...rest);
  });
  t.mock.method(fsp, "readFile", async (target, ...rest) => {
    if (target === cfgPath) {
      readCalls += 1;
      if (readCalls === 1) {
        const err = new Error("busy");
        err.code = "EBUSY";
        throw err;
      }
      return JSON.stringify({ site: { title: "Recovered" } });
    }
    return origRead.call(fsp, target, ...rest);
  });
  t.mock.method(console, "warn", () => {});

  await assert.rejects(() => serverConfig.readConfigFile(cfgPath, { now: () => clock, retryDelayMs: 500 }), (err) => err.statusCode === 503);
  // 退避期间复用失败结果，不重复读取。
  clock += 200;
  await assert.rejects(() => serverConfig.readConfigFile(cfgPath, { now: () => clock, retryDelayMs: 500 }), (err) => err.statusCode === 503);
  assert.equal(readCalls, 1);

  // 超过退避期后即使文件签名完全未变，也自动重试并恢复为 ready。
  clock += 400;
  const recovered = await serverConfig.readConfigFile(cfgPath, { now: () => clock, retryDelayMs: 500 });
  assert.equal(recovered.site.title, "Recovered");
  assert.equal(serverConfig.configFileStatus(cfgPath).status, "ready");
});

test("#52: 并发配置读取乱序完成时，迟到的旧快照不得覆盖已提交的新有效快照", async (t) => {
  const cfgPath = path.resolve("virtual-race-docs.config.json");
  let mode = "old";
  const oldGate = Promise.withResolvers();
  const origStat = fsp.stat;
  const origRead = fsp.readFile;
  t.mock.method(fsp, "stat", async (target, ...rest) => {
    if (target !== cfgPath) return origStat.call(fsp, target, ...rest);
    if (mode === "missing") {
      const err = new Error("missing");
      err.code = "ENOENT";
      throw err;
    }
    return mode === "old"
      ? { dev: 1, ino: 1, size: 10, mtimeMs: 100, ctimeMs: 100 }
      : { dev: 1, ino: 2, size: 20, mtimeMs: 200, ctimeMs: 200 };
  });
  t.mock.method(fsp, "readFile", async (target, ...rest) => {
    if (target !== cfgPath) return origRead.call(fsp, target, ...rest);
    if (mode === "old") {
      await oldGate.promise;
      return JSON.stringify({ site: { title: "Old" } });
    }
    return JSON.stringify({ site: { title: "New" } });
  });
  t.mock.method(console, "warn", () => {});

  const readA = serverConfig.readConfigFile(cfgPath);
  await new Promise((resolve) => setImmediate(resolve));
  mode = "new";
  const resultB = await serverConfig.readConfigFile(cfgPath);
  assert.equal(resultB.site.title, "New");
  oldGate.resolve();
  await readA;

  mode = "missing";
  const degraded = await serverConfig.readConfigFile(cfgPath);
  assert.equal(degraded.site.title, "New", "降级回退必须保留已提交的新配置，而非迟到的旧快照");
  assert.equal(serverConfig.configFileStatus(cfgPath).status, "degraded");
});

test("#34: llms.txt 正确编码文件名中的括号与空格，Markdown 解析后完整还原原路径", () => {
  const docs = [
    makeDoc("a)b.md", { title: "Entry" }),
    makeDoc("dir/中文 (1)).md", { title: "Nested" })
  ];
  const dynamicMd = serverExports.renderLlms(docs, serverConfig.mergeConfig({ site: { url: "https://docs.example/" } }));
  const domDyn = new JSDOM(marked.parse(dynamicMd));
  try {
    const hrefs = Array.from(domDyn.window.document.querySelectorAll("a"), (a) => a.getAttribute("href"));
    assert.equal(new URL(hrefs[0]).searchParams.get("path"), "a)b.md");
    assert.equal(new URL(hrefs[1]).searchParams.get("path"), "dir/中文 (1)).md");
  } finally {
    domDyn.window.close();
  }

  const staticMd = serverExports.renderLlms(docs, serverConfig.mergeConfig({}), {
    markdownUrl: (doc) => staticBuild.publicPath("/docs/", `markdown/${doc.path}`)
  });
  const domStatic = new JSDOM(marked.parse(staticMd));
  try {
    const hrefs = Array.from(domStatic.window.document.querySelectorAll("a"), (a) => a.getAttribute("href"));
    assert.equal(decodeURIComponent(hrefs[0].slice("/docs/markdown/".length)), "a)b.md");
    assert.equal(decodeURIComponent(hrefs[1].slice("/docs/markdown/".length)), "dir/中文 (1)).md");
  } finally {
    domStatic.window.close();
  }
});

test("#40: 收紧 indexBytes 时在途旧预算扫描不会把超预算快照标为 ready", async () => {
  const gate = Promise.withResolvers();
  const budgets = [];
  const store = serverIndex.createDocumentIndexStore({
    watch() {
      const e = new EventEmitter();
      e.close = () => {};
      return e;
    },
    async scan(dir, { maxBytes }) {
      budgets.push(maxBytes);
      if (maxBytes === 100) await gate.promise;
      if (maxBytes < 60) {
        const err = new Error("文档索引超过内容字节预算");
        err.statusCode = 422;
        throw err;
      }
      return { documents: [makeDoc("a.md")], directories: new Set([dir]), directoryMetadata: new Map(), contentBytes: 60, connectSources: [], filesystemSignature: "sig" };
    }
  });
  const dir = path.resolve("virtual-budget-root");
  const req1 = store.getDocumentIndex(dir, { maxBytes: 100 });
  await new Promise((resolve) => setImmediate(resolve));
  const req2 = store.getDocumentIndex(dir, { maxBytes: 10 });
  gate.resolve();
  const res1 = await req1;
  assert.equal(res1.contentBytes, 60);
  await assert.rejects(() => req2, /内容字节预算/);
  assert.deepEqual(budgets, [100, 10]);
  store.closeDocumentIndexWatchers();
});

test("#43/#73: 对象形式 .ico favicon 输出 image/x-icon，site.seo.themeColor 输出唯一首屏 meta", () => {
  const cfg = serverConfig.mergeConfig({
    site: {
      favicon: { src: "assets/brand.ico" },
      themeColor: "#112233",
      seo: { themeColor: "#357abc" }
    }
  });
  const html = server.renderPage(TEMPLATE, cfg, null, "https://docs.test/");
  const dom = new JSDOM(html);
  try {
    const icon = dom.window.document.getElementById("site-favicon");
    assert.equal(icon.getAttribute("type"), "image/x-icon");
    const themeMetas = dom.window.document.querySelectorAll('meta[name="theme-color"]');
    assert.equal(themeMetas.length, 1);
    assert.equal(themeMetas[0].getAttribute("content"), "#357abc");
  } finally {
    dom.window.close();
  }

  const icoAlias = serverConfig.mergeConfig({ site: { ico: { url: "assets/icon.ico?v=2" } } });
  const dom2 = new JSDOM(server.renderPage(TEMPLATE, icoAlias, null, "https://docs.test/"));
  try {
    assert.equal(dom2.window.document.getElementById("site-favicon").getAttribute("type"), "image/x-icon");
    assert.equal(dom2.window.document.querySelectorAll('meta[name="theme-color"]').length, 0);
  } finally {
    dom2.window.close();
  }
});

test("#57: 错误状态（503 /readyz、404 页面）不返回 ETag 也不被改写为 304", async () => {
  await withTempDir(async (docsDir) => {
    const opts = {
      loadConfig: async () => ({ config: serverConfig.mergeConfig({}), docsDir, configStatus: { status: "degraded", error: "坏配置" } }),
      getDocumentIndex: async () => ({ documents: [makeDoc("a.md")], directoryMetadata: new Map(), health: { status: "ready" } })
    };
    const r1 = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/readyz", headers: { host: "localhost" } }, r1, opts);
    assert.equal(r1.statusCode, 503);
    assert.equal(r1.headers.ETag, undefined);

    const r2 = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/readyz", headers: { host: "localhost", "if-none-match": "*" } }, r2, opts);
    assert.equal(r2.statusCode, 503);
    assert.match(r2.body(), /degraded/);

    const r404 = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/missing-page", headers: { host: "localhost", "if-none-match": "*" } }, r404, opts);
    assert.equal(r404.statusCode, 404);

    // 正常 200 /llms.txt 仍支持条件 304 与通配符/弱匹配。
    const ok = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/llms.txt", headers: { host: "localhost" } }, ok, opts);
    assert.equal(ok.statusCode, 200);
    const ok304 = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/llms.txt", headers: { host: "localhost", "if-none-match": `W/${ok.headers.ETag}` } }, ok304, opts);
    assert.equal(ok304.statusCode, 304);
  });
});

test("#64: 未配置 home 且无根 index/README 时按实际导航树排序选首篇", () => {
  const docs = [
    makeDoc("alpha.md", { title: "Alpha", order: 20 }),
    makeDoc("beta.md", { title: "Beta", order: 1 }),
    makeDoc("sub/index.md", { title: "Sub Index", order: 5 })
  ];
  const cfg = serverConfig.mergeConfig({});
  const tree = server.createTree(docs, cfg);
  assert.equal(serverIndex.preferredDocument(docs, cfg, { tree }).path, "beta.md");
  assert.equal(serverIndex.preferredDocument(docs, cfg).path, "beta.md");

  const localeDocs = [
    makeDoc("z.md", { title: "Zebra", createdAtMs: 100 }),
    makeDoc("a.md", { title: "Apple", createdAtMs: 200 })
  ];
  assert.equal(serverIndex.preferredDocument(localeDocs, serverConfig.mergeConfig({ sidebar: { sort: "locale" } })).path, "a.md");
  assert.equal(serverIndex.preferredDocument(localeDocs, serverConfig.mergeConfig({ sidebar: { sort: "createdAt" } })).path, "z.md");
});

// ---------- Group 6: Content-Check & Static Build (#14, #17, #25, #30, #32, #37, #38, #39, #45, #55, #66) ----------

test("#25/#37/#38/#39/#55: 内容检查支持内联 PNG、Windows 配置路径、对象图片配置、脚注正文并捕获资源大小写错误", async () => {
  await withTempDir(async (docsDir) => {
    const png1x1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    await fsp.mkdir(path.join(docsDir, "guides"), { recursive: true });
    await fsp.mkdir(path.join(docsDir, "images"), { recursive: true });
    await fsp.writeFile(path.join(docsDir, "images/Logo.png"), Buffer.from([1, 2, 3, 4]));
    await fsp.writeFile(path.join(docsDir, "images/brand.ico"), Buffer.from([0, 0, 1, 0]));
    await fsp.writeFile(path.join(docsDir, "guides/intro.md"), [
      "# 入门",
      "",
      `![内联](${png1x1})`,
      "",
      "![正确大小写](../images/Logo.png)",
      "",
      "命中率[^ratio]。",
      "",
      "[^ratio]: 50% of requests are cached."
    ].join("\n"));

    const configPath = path.join(docsDir, "docs.config.json");
    await fsp.writeFile(configPath, JSON.stringify({
      home: "guides\\intro.md",
      topbar: { links: [{ label: "入门", path: "guides\\intro.md" }, { label: "别名", doc: "/guides/intro.md" }] },
      site: {
        logo: { src: "images/Logo.png", alt: "Logo" },
        favicon: { src: "images/brand.ico" },
        ico: { url: "images/brand.ico" },
        seo: { image: { url: "https://img.example/cover.png" } }
      }
    }));

    const ok = await contentCheck.checkContent({ docsDir, configPath });
    assert.deepEqual(ok.errors, []);

    // #38: 资源文件名大小写不一致必须被拒绝（即便在大小写不敏感的 Windows 上）。
    await fsp.writeFile(path.join(docsDir, "guides/case-bad.md"), "# 错误大小写\n\n![坏](../images/logo.png)\n");
    const badCase = await contentCheck.checkContent({ docsDir, configPath });
    assert.ok(badCase.errors.some((item) => item.code === "asset-invalid" && /大小写|不存在/.test(item.message)));

    // #39: 非法图片对象应被拒绝。
    await fsp.writeFile(configPath, JSON.stringify({ site: { logo: { alt: "缺地址" } } }));
    const badImg = await contentCheck.checkContent({ docsDir, configPath });
    assert.ok(badImg.errors.some((item) => item.code === "config-type" && /site\.logo/.test(item.message)));
  });
});

test("#45/#66: 预检与实际索引共享同一 limits.indexBytes 计量边界，静态构建校验冻结快照", async () => {
  await withTempDir(async (docsDir) => {
    await fsp.writeFile(path.join(docsDir, "demo.md"), "# Docs\n\nHello world.\n");
    const configPath = path.join(docsDir, "docs.config.json");
    await fsp.writeFile(configPath, JSON.stringify({ home: "demo.md", limits: { indexBytes: 256 } }));

    // #45: 两者对 256 字节预算一致拒绝。
    const checkFail = await contentCheck.checkContent({ docsDir, configPath });
    assert.ok(checkFail.errors.length > 0);
    await assert.rejects(() => serverIndex.scanDocuments(docsDir, { maxBytes: 256 }), /内容字节预算/);

    // 放宽预算后一致通过。
    await fsp.writeFile(configPath, JSON.stringify({ home: "demo.md", limits: { indexBytes: 4096 } }));
    const checkPass = await contentCheck.checkContent({ docsDir, configPath });
    assert.deepEqual(checkPass.errors, []);

    // #66: 扫描后磁盘修改断链，传入冻结 snapshot 仍校验原扫描快照。
    await fsp.writeFile(path.join(docsDir, "demo.md"), "# Docs\n\n[broken](missing.md)\n");
    const scanned = await serverIndex.scanDocuments(docsDir, { maxBytes: 4096, includeSnapshot: true });
    // 作者在扫描后修复磁盘文件：
    await fsp.writeFile(path.join(docsDir, "demo.md"), "# Docs\n\nFixed.\n");
    const checkedSnapshot = await contentCheck.checkContent({
      docsDir,
      configPath,
      documents: scanned.documents,
      directoryMetadata: scanned.directoryMetadata,
      snapshot: scanned.snapshot
    });
    assert.ok(checkedSnapshot.errors.some((item) => item.code === "document-missing"), "冻结快照中的断链必须仍被检出");
  });
});

test("#14/#30/#32: 深层静态页重写全部脚本、--site-url 覆盖全链路 SEO 且预检阻止覆盖运行时保留资源", async () => {
  await withTempDir(async (root) => {
    const docsDir = path.join(root, "docs");
    const outDir = path.join(root, "out");
    await fsp.mkdir(path.join(docsDir, "a/b"), { recursive: true });
    await fsp.writeFile(path.join(docsDir, "README.md"), "# 首页\n");
    await fsp.writeFile(path.join(docsDir, "a/b/deep.md"), "# 深层文档\n");
    await fsp.writeFile(path.join(docsDir, "cover.png"), Buffer.from([1, 2, 3, 4]));

    await staticBuild.buildStaticSite({
      docsDir,
      outDir,
      base: "/reference/",
      siteUrl: "https://new.example",
      config: {
        site: {
          url: "https://old.example/previous/",
          seo: { image: "cover.png" }
        }
      }
    });

    // #14: 深层 HTML 中所有本地脚本与样式都以 /reference/ 开头并指向真实产物文件。
    const deepHtml = await fsp.readFile(path.join(outDir, "a/b/deep.html"), "utf8");
    const dom = new JSDOM(deepHtml);
    try {
      const scripts = Array.from(dom.window.document.querySelectorAll("script[src]"), (el) => el.getAttribute("src"));
      assert.ok(scripts.length >= 18);
      for (const src of scripts) {
        assert.ok(src.startsWith("/reference/"), `脚本 ${src} 必须带基路径`);
        await fsp.access(path.join(outDir, ...src.slice("/reference/".length).split("/")));
      }
      // #30: canonical、og:url、og:image、twitter:image 均使用覆盖后的新域名。
      assert.equal(dom.window.document.querySelector('link[rel="canonical"]').getAttribute("href"), "https://new.example/reference/a/b/deep.html");
      assert.equal(dom.window.document.querySelector('meta[property="og:image"]').getAttribute("content"), "https://new.example/reference/assets/cover.png");
      assert.equal(dom.window.document.querySelector('meta[name="twitter:image"]').getAttribute("content"), "https://new.example/reference/assets/cover.png");
    } finally {
      dom.window.close();
    }
    const bootstrap = JSON.parse(await fsp.readFile(path.join(outDir, "bootstrap.json"), "utf8"));
    assert.equal(bootstrap.config.site.url, "https://new.example/reference/");

    // #32: 文档路径与运行时保留资源（如 vendor/oauth2-redirect.html）冲突必须在构建前被拒绝。
    assert.throws(
      () => staticBuild.assertUniqueDocumentOutputs([makeDoc("vendor/oauth2-redirect.md")]),
      /输出路径冲突.*vendor\/oauth2-redirect/i
    );
    assert.throws(
      () => staticBuild.assertUniqueDocumentOutputs([makeDoc("Vendor/OAuth2-Redirect.md")]),
      /输出路径冲突/i
    );
    assert.throws(
      () => staticBuild.assertUniqueDocumentOutputs([makeDoc("vendor/katex/custom.md")]),
      /输出路径冲突/i
    );
  });
});

test("#17: 默认 dist 仅含受控双 vendor 运行时缓存时允许静态构建覆盖，含未知文件时仍拒绝", async () => {
  await withTempDir(async (dir) => {
    const docsDir = path.join(dir, "docs");
    const defaultDist = path.join(dir, "dist");
    await fsp.mkdir(docsDir, { recursive: true });
    await fsp.writeFile(path.join(docsDir, "README.md"), "# 首页\n");
    await fsp.mkdir(path.join(defaultDist, "vendor"), { recursive: true });
    await fsp.writeFile(path.join(defaultDist, "vendor/highlight.min.js"), "// h");
    await fsp.writeFile(path.join(defaultDist, "vendor/api-renderer.js"), "// a");
    await fsp.writeFile(path.join(defaultDist, "vendor/user-extra.txt"), "keep");

    await assert.rejects(
      () => staticBuild.buildStaticSite({ docsDir, outDir: defaultDist, defaultDistDir: defaultDist }),
      /拒绝覆盖/
    );
    assert.equal(await fsp.readFile(path.join(defaultDist, "vendor/user-extra.txt"), "utf8"), "keep");

    await fsp.unlink(path.join(defaultDist, "vendor/user-extra.txt"));
    // 非默认输出目录即使仅有双 vendor 缓存也仍被拒绝，防止误覆盖任意目录。
    await assert.rejects(
      () => staticBuild.buildStaticSite({ docsDir, outDir: defaultDist }),
      /拒绝覆盖/
    );
    const built = await staticBuild.buildStaticSite({ docsDir, outDir: defaultDist, defaultDistDir: defaultDist });
    assert.equal(built.documents, 1);
  });
});

test("#78: OpenAPI 合同或嵌套引用变更更新公开文档 updatedAt 与动态/静态 sitemap lastmod，失败更新不污染旧快照", async () => {
  await withTempDir(async (dir) => {
    const docsDir = path.join(dir, "docs");
    const outDir = path.join(dir, "out");
    await fsp.mkdir(docsDir, { recursive: true });
    const mdFile = path.join(docsDir, "api.md");
    const plainFile = path.join(docsDir, "plain.md");
    const specFile = path.join(docsDir, "openapi.json");
    const schemaFile = path.join(docsDir, "item.schema.json");

    const t1 = new Date("2026-01-01T00:00:00.000Z");
    const t3 = new Date("2026-01-03T00:00:00.000Z");
    const t5 = new Date("2026-01-05T00:00:00.000Z");
    const t6 = new Date("2026-01-06T00:00:00.000Z");
    const t7 = new Date("2026-01-07T00:00:00.000Z");

    await fsp.writeFile(mdFile, "---\ntitle: 接口文档\nopenapi: openapi.json\n---\n\n# 接口文档\n");
    await fsp.writeFile(plainFile, "# 普通文档\n");
    await fsp.writeFile(schemaFile, JSON.stringify({ type: "object", properties: { id: { type: "string" } } }));
    await fsp.writeFile(specFile, JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Version 1", version: "1.0.0" },
      paths: {
        "/items": {
          get: {
            responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "./item.schema.json" } } } } }
          }
        }
      }
    }));
    await fsp.utimes(mdFile, t1, t1);
    await fsp.utimes(plainFile, t1, t1);
    await fsp.utimes(schemaFile, t1, t1);
    await fsp.utimes(specFile, t3, t3);

    const cache = new Map();
    const config = serverConfig.mergeConfig({ site: { url: "https://docs.example/" } });

    // 首次扫描：API 文档反映较新的合同时间 (Jan 3)，普通文档仍使用自身时间 (Jan 1)。
    const scan1 = await serverIndex.scanDocuments(docsDir, { cache });
    const api1 = scan1.documents.find((d) => d.path === "api.md");
    const plain1 = scan1.documents.find((d) => d.path === "plain.md");
    assert.equal(api1.updatedAt, t3.toISOString());
    assert.equal(plain1.updatedAt, t1.toISOString());
    assert.equal(server.publicDocument(api1, config).updatedAt, t3.toISOString());
    const sitemap1 = server.renderSitemap(scan1.documents, "https://docs.example/");
    assert.ok(sitemap1.includes(`<loc>https://docs.example/?doc=api.md</loc><lastmod>${t3.toISOString()}</lastmod>`));

    // 仅修改根合同到 Jan 5
    await fsp.writeFile(specFile, JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Version 2", version: "2.0.0" },
      paths: {
        "/items": {
          get: {
            responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "./item.schema.json" } } } } }
          }
        }
      }
    }));
    await fsp.utimes(specFile, t5, t5);
    const scan2 = await serverIndex.scanDocuments(docsDir, { cache });
    const api2 = scan2.documents.find((d) => d.path === "api.md");
    assert.equal(api2.apiReference.title, "Version 2");
    assert.equal(api2.updatedAt, t5.toISOString());

    // 仅修改嵌套 $ref schema 到 Jan 6
    await fsp.writeFile(schemaFile, JSON.stringify({ type: "object", properties: { id: { type: "string" }, name: { type: "string" } } }));
    await fsp.utimes(schemaFile, t6, t6);
    const scan3 = await serverIndex.scanDocuments(docsDir, { cache });
    const api3 = scan3.documents.find((d) => d.path === "api.md");
    assert.equal(api3.updatedAt, t6.toISOString());

    // 未变更重复扫描命中缓存并保持 Jan 6
    const scan3Repeat = await serverIndex.scanDocuments(docsDir, { cache });
    assert.equal(scan3Repeat.documents.find((d) => d.path === "api.md").updatedAt, t6.toISOString());

    // 静态构建 sitemap.xml 与动态一致
    await staticBuild.buildStaticSite({ docsDir, outDir, siteUrl: "https://docs.example" });
    const staticSitemap = await fsp.readFile(path.join(outDir, "sitemap.xml"), "utf8");
    assert.ok(staticSitemap.includes(`<loc>https://docs.example/api.html</loc><lastmod>${t6.toISOString()}</lastmod>`));

    // 再修改 Markdown 至 Jan 7
    await fsp.writeFile(mdFile, "---\ntitle: 接口文档\nopenapi: openapi.json\n---\n\n# 接口文档更新\n");
    await fsp.utimes(mdFile, t7, t7);
    const scan4 = await serverIndex.scanDocuments(docsDir, { cache });
    assert.equal(scan4.documents.find((d) => d.path === "api.md").updatedAt, t7.toISOString());

    // 失败的合同更新不应提前污染上一份有效快照的 updatedAt
    const store = serverIndex.createDocumentIndexStore({ watch: () => { throw new Error("no watch"); }, pollIntervalMs: 0 });
    const ready = await store.getDocumentIndex(docsDir);
    assert.equal(ready.documents.find((d) => d.path === "api.md").updatedAt, t7.toISOString());
    await fsp.writeFile(specFile, "{ broken json");
    const t8 = new Date("2026-01-08T00:00:00.000Z");
    await fsp.utimes(specFile, t8, t8);
    store.markDocumentIndexDirty(store.states.get(path.resolve(docsDir)));
    const degraded = await store.getDocumentIndex(docsDir);
    assert.equal(degraded.health.status, "degraded");
    assert.equal(degraded.documents.find((d) => d.path === "api.md").updatedAt, t7.toISOString());
    store.closeDocumentIndexWatchers();
  });
});

test("#79: 动态子路径挂载统一首屏资源、API 路由、Markdown/资源链接与 SEO 导出，同时兼容去前缀与保前缀反代", async () => {
  await withTempDir(async (docsDir) => {
    await fsp.mkdir(path.join(docsDir, "assets"), { recursive: true });
    await fsp.writeFile(path.join(docsDir, "assets/logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await fsp.writeFile(path.join(docsDir, "assets/manual.pdf"), Buffer.from("%PDF-1.4\n"));
    await fsp.writeFile(path.join(docsDir, "README.md"), "# 首页\n\n[指南](guide.md) ![图](assets/logo.png?v=2) [下载](assets/manual.pdf#page=2)\n");
    await fsp.writeFile(path.join(docsDir, "guide.md"), "# 指南\n\n子路径搜索关键词 subpathneedle\n");
    const config = serverConfig.mergeConfig({
      site: {
        url: "https://docs.example/manual/",
        favicon: "assets/logo.png",
        seo: { image: "assets/logo.png" }
      }
    });
    const scanned = await serverIndex.scanDocuments(docsDir);
    const opts = {
      loadConfig: async () => ({ config, docsDir, configStatus: { status: "ready" } }),
      getDocumentIndex: async () => ({ ...scanned, health: { status: "ready" } })
    };

    // 1. 去前缀反代（接收 / 与 /api/*）与保留前缀反代（接收 /manual/ 与 /manual/api/*）均正常工作
    for (const [homeUrl, bootstrapUrl, docUrl, searchUrl] of [
      ["/", "/api/bootstrap", "/api/document?path=README.md", "/api/search?q=subpathneedle"],
      ["/manual/", "/manual/api/bootstrap", "/manual/api/document?path=README.md", "/manual/api/search?q=subpathneedle"]
    ]) {
      const homeRes = memoryResponse();
      await server.handleRequest({ method: "GET", url: homeUrl, headers: { host: "docs.example" } }, homeRes, opts);
      assert.equal(homeRes.statusCode, 200);
      const homeBody = homeRes.body();
      assert.match(homeBody, /<meta name="docskit-base" content="\/manual\/" \/>/);
      assert.match(homeBody, /href="\/manual\/css\/base\.css"/);
      assert.match(homeBody, /href="\/manual\/vendor\/katex\/katex\.min\.css"/);
      assert.match(homeBody, /src="\/manual\/script\.js"/);
      assert.match(homeBody, /class="brand" href="\/manual\/"/);
      assert.match(homeBody, /id="site-favicon" href="\/manual\/api\/asset\?path=assets%2Flogo\.png"/);
      assert.match(homeBody, /property="og:image" content="https:\/\/docs\.example\/manual\/api\/asset\?path=assets%2Flogo\.png"/);
      assert.match(homeBody, /rel="canonical" href="https:\/\/docs\.example\/manual\/\?doc=README\.md"/);

      const bootRes = memoryResponse();
      await server.handleRequest({ method: "GET", url: bootstrapUrl, headers: { host: "docs.example" } }, bootRes, opts);
      assert.equal(bootRes.statusCode, 200);
      const boot = JSON.parse(bootRes.body());
      assert.equal(boot.basePath, "/manual/");
      assert.equal(boot.llmsUrl, "/manual/llms.txt");
      assert.equal(boot.llmsFullUrl, "/manual/llms-full.txt");

      const docRes = memoryResponse();
      await server.handleRequest({ method: "GET", url: docUrl, headers: { host: "docs.example" } }, docRes, opts);
      assert.equal(docRes.statusCode, 200);
      const doc = JSON.parse(docRes.body());
      assert.equal(doc.markdownUrl, "/manual/api/markdown?path=README.md");
      assert.match(doc.html, /href="\/manual\/\?doc=guide\.md"/);
      assert.match(doc.html, /src="\/manual\/api\/asset\?path=assets%2Flogo\.png&amp;v=2"/);
      assert.match(doc.html, /href="\/manual\/api\/download\?path=assets%2Fmanual\.pdf#page=2"/);

      const searchRes = memoryResponse();
      await server.handleRequest({ method: "GET", url: searchUrl, headers: { host: "docs.example" } }, searchRes, opts);
      assert.equal(searchRes.statusCode, 200);
      assert.equal(JSON.parse(searchRes.body()).results[0].path, "guide.md");
    }

    // 2. 探针、robots、sitemap、llms 与非匹配前缀 POST 保护
    const readyRes = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/readyz", headers: { host: "127.0.0.1" } }, readyRes, opts);
    assert.equal(readyRes.statusCode, 200);

    const badPost = memoryResponse();
    await server.handleRequest({ method: "POST", url: "/other/api/proxy", headers: { host: "docs.example" } }, badPost, opts);
    assert.equal(badPost.statusCode, 405);

    const sitemapRes = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/manual/sitemap.xml", headers: { host: "docs.example" } }, sitemapRes, opts);
    assert.equal(sitemapRes.statusCode, 200);
    assert.match(sitemapRes.body(), /<loc>https:\/\/docs\.example\/manual\/<\/loc>/);
    assert.match(sitemapRes.body(), /<loc>https:\/\/docs\.example\/manual\/\?doc=guide\.md<\/loc>/);

    const llmsRes = memoryResponse();
    await server.handleRequest({ method: "GET", url: "/manual/llms.txt", headers: { host: "docs.example" } }, llmsRes, opts);
    assert.equal(llmsRes.statusCode, 200);
    assert.match(llmsRes.body(), /\(https:\/\/docs\.example\/manual\/api\/markdown\?path=guide\.md\)/);
  });
});
