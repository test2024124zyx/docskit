"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { scanDocuments, createDocumentIndexStore } = require("../server-index");

function apiSpec(title) {
  return {
    openapi: "3.1.0",
    info: { title, version: "1.0.0" },
    paths: { "/items": { get: { responses: { "200": { description: "成功" } } } } }
  };
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docskit-index-cache-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "README.md"), "# 首页\n\n首页正文\n", "utf8");
  await fs.mkdir(path.join(root, "guide"));
  await fs.writeFile(path.join(root, "guide", "intro.md"), "---\ntitle: 指南\n---\n# 指南正文\n", "utf8");
  await fs.writeFile(path.join(root, "api.md"), "---\nopenapi: spec.json\n---\n# 接口说明\n", "utf8");
  await fs.writeFile(path.join(root, "spec.json"), JSON.stringify(apiSpec("接口一")), "utf8");
  return root;
}

test("索引解析缓存复用未变更文档，并在 Markdown 或合同变化时精确失效", async (t) => {
  const root = await fixture(t);
  const cache = new Map();
  const first = await scanDocuments(root, { cache });
  const second = await scanDocuments(root, { cache });
  assert.equal(cache.size, 3);
  assert.deepEqual(second.documents.map((document) => document.path), first.documents.map((document) => document.path));
  for (const document of second.documents) {
    assert.equal(document, first.documents.find((entry) => entry.path === document.path));
  }

  // 只修改合同文件，Markdown 未变化时 API 文档仍必须重新解析。
  await fs.writeFile(path.join(root, "spec.json"), JSON.stringify(apiSpec("接口二-变更")), "utf8");
  const third = await scanDocuments(root, { cache });
  const latestApi = third.documents.find((document) => document.path === "api.md");
  assert.notEqual(latestApi, first.documents.find((document) => document.path === "api.md"));
  assert.equal(latestApi.apiReference.title, "接口二-变更");
  assert.equal(
    third.documents.find((document) => document.path === "README.md"),
    first.documents.find((document) => document.path === "README.md")
  );

  // 只修改一篇普通文档，其他文档继续复用缓存对象。
  await fs.writeFile(path.join(root, "guide", "intro.md"), "# 指南更新\n", "utf8");
  const fourth = await scanDocuments(root, { cache });
  assert.notEqual(
    fourth.documents.find((document) => document.path === "guide/intro.md"),
    third.documents.find((document) => document.path === "guide/intro.md")
  );
  assert.equal(
    fourth.documents.find((document) => document.path === "README.md"),
    third.documents.find((document) => document.path === "README.md")
  );

  // 文件删除后缓存条目在下一次成功扫描时清理。
  await fs.rm(path.join(root, "guide", "intro.md"));
  const fifth = await scanDocuments(root, { cache });
  assert.equal(cache.has("guide/intro.md"), false);
  assert.equal(fifth.documents.some((document) => document.path === "guide/intro.md"), false);
});

test("并发扫描保持目录优先和名称排序的稳定文档顺序", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docskit-index-order-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "folder", "nested"), { recursive: true });
  for (let index = 0; index < 40; index += 1) {
    await fs.writeFile(path.join(root, `doc-${index}.md`), `# 文档 ${index}\n`, "utf8");
  }
  await fs.writeFile(path.join(root, "a.md"), "# 根目录 A\n", "utf8");
  await fs.writeFile(path.join(root, "folder", "b.md"), "# 目录 B\n", "utf8");
  await fs.writeFile(path.join(root, "folder", "nested", "c.md"), "# 嵌套 C\n", "utf8");
  const result = await scanDocuments(root);
  assert.deepEqual(result.documents.map((document) => document.path), [
    "folder/nested/c.md",
    "folder/b.md",
    "a.md",
    ...Array.from({ length: 40 }, (_, index) => `doc-${index}.md`)
  ]);
});

test("隐藏文档缓存避免重复读取，且缓存不会绕过字节预算", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docskit-index-cache-hidden-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "visible.md"), "# 可见\n\n正文内容\n", "utf8");
  await fs.writeFile(path.join(root, "hidden.md"), "---\nhidden: true\n---\n# 隐藏\n\n秘密\n", "utf8");
  const cache = new Map();
  const first = await scanDocuments(root, { cache });
  assert.equal(first.documents.length, 1);
  assert.equal(cache.get("hidden.md").hidden, true);
  const second = await scanDocuments(root, { cache });
  assert.equal(second.documents.length, 1);
  assert.equal(second.documents[0], first.documents[0]);
  await assert.rejects(() => scanDocuments(root, { cache, maxBytes: 10 }), /字节预算/);
});

test("目录监听覆盖全部目录时降低兜底签名扫描频率，监听不可用时保持高频", async () => {
  function createStore(options) {
    return createDocumentIndexStore({
      scan: async (root) => ({ documents: [], directories: new Set([root]), directoryMetadata: new Map(), filesystemSignature: "v1" }),
      ...options
    });
  }
  // 监听正常：超过基础间隔但未到放宽间隔不触发全量签名扫描，达到放宽间隔后再兜底校验。
  let tick = 0;
  let checks = 0;
  const watched = createStore({
    now: () => tick,
    pollIntervalMs: 100,
    relaxedPollIntervalMs: 10000,
    watch: () => ({ on() {}, close() {} }),
    signature: async () => { checks += 1; return "v1"; }
  });
  await watched.getDocumentIndex("/docs");
  const baseline = checks;
  tick = 500;
  await watched.getDocumentIndex("/docs");
  assert.equal(checks, baseline);
  tick = 10000;
  await watched.getDocumentIndex("/docs");
  assert.equal(checks, baseline + 1);
  watched.closeDocumentIndexWatchers();

  // 监听不可用：回归基础间隔，文件系统事件缺失时更新延迟不超过基础轮询。
  let fallbackTick = 0;
  let fallbackChecks = 0;
  const fallback = createStore({
    now: () => fallbackTick,
    pollIntervalMs: 100,
    relaxedPollIntervalMs: 10000,
    watch: () => { throw new Error("不支持监听"); },
    signature: async () => { fallbackChecks += 1; return "v1"; }
  });
  await fallback.getDocumentIndex("/docs");
  const fallbackBaseline = fallbackChecks;
  fallbackTick = 200;
  await fallback.getDocumentIndex("/docs");
  assert.equal(fallbackChecks, fallbackBaseline + 1);
  fallback.closeDocumentIndexWatchers();
});
