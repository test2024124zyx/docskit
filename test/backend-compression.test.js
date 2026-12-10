"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const zlib = require("node:zlib");
const { Writable } = require("node:stream");
const { handleRequest, mergeConfig } = require("../server");
const compression = require("../server-compression");

async function request(pathname, options, headers = {}) {
  const chunks = [];
  const response = new Writable({ write(chunk, encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
  response.writeHead = (status, values) => { response.statusCode = status; response.headers = values; };
  await handleRequest({ url: pathname, method: "GET", headers: { host: "localhost", ...headers } }, response, options);
  response.buffer = Buffer.concat(chunks);
  return response;
}

function indexFixture() {
  const documents = Array.from({ length: 30 }, (_, index) => ({
    type: "file",
    path: `doc-${index}.md`,
    title: `文档 ${index}`,
    description: "用于压缩测试的文档摘要".repeat(8),
    order: index,
    icon: "",
    hidden: false,
    body: `# 文档 ${index}\n\n${"正文内容".repeat(200)}`,
    plainBody: "文档正文",
    searchText: "文档 正文",
    sections: [],
    updatedAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    createdAtMs: index + 1
  }));
  return { documents, directoryMetadata: new Map() };
}

function serverOptions() {
  const config = mergeConfig({});
  const index = indexFixture();
  return {
    config,
    index,
    options: {
      loadConfig: async () => ({ config, docsDir: path.resolve("docs") }),
      getDocumentIndex: async () => index
    }
  };
}

test("文本响应按 Accept-Encoding 协商 gzip/brotli 并使用变体 ETag", async () => {
  const { options } = serverOptions();
  const gzip = await request("/api/bootstrap", options, { "accept-encoding": "gzip" });
  assert.equal(gzip.statusCode, 200);
  assert.equal(gzip.headers["Content-Encoding"], "gzip");
  assert.match(gzip.headers.Vary, /Accept-Encoding/i);
  assert.match(gzip.headers.ETag, /-gzip"$/);
  const gzipPayload = JSON.parse(zlib.gunzipSync(gzip.buffer).toString("utf8"));
  assert.equal(gzipPayload.defaultPath, "doc-0.md");

  const cached = await request("/api/bootstrap", options, {
    "accept-encoding": "gzip",
    "if-none-match": gzip.headers.ETag
  });
  assert.equal(cached.statusCode, 304);
  assert.equal(cached.buffer.length, 0);

  const brotli = await request("/api/bootstrap", options, { "accept-encoding": "br, gzip" });
  assert.equal(brotli.headers["Content-Encoding"], "br");
  assert.match(brotli.headers.ETag, /-br"$/);
  const brotliPayload = JSON.parse(zlib.brotliDecompressSync(brotli.buffer).toString("utf8"));
  assert.equal(brotliPayload.tree.length, 30);

  const identity = await request("/api/bootstrap", options, { "accept-encoding": "gzip;q=0, br;q=0" });
  assert.equal(identity.headers["Content-Encoding"], undefined);
  assert.equal(JSON.parse(identity.buffer.toString("utf8")).defaultPath, "doc-0.md");
});

test("小于阈值或客户端未声明编码时保持原始响应", async () => {
  const { options } = serverOptions();
  const small = await request("/healthz", options, { "accept-encoding": "gzip" });
  assert.equal(small.headers["Content-Encoding"], undefined);
  assert.equal(JSON.parse(small.buffer.toString("utf8")).status, "ok");

  const plain = await request("/api/bootstrap", options);
  assert.equal(plain.headers["Content-Encoding"], undefined);
  assert.match(plain.headers.Vary, /Accept-Encoding/i);
  assert.ok(plain.buffer.length > compression.MIN_COMPRESS_BYTES);
});

test("压缩协商解析 q 值、通配符和不可压缩类型", () => {
  assert.equal(compression.selectEncoding("br, gzip", "text/html; charset=utf-8"), "br");
  assert.equal(compression.selectEncoding("gzip;q=0.9, br;q=0.4", "application/json"), "gzip");
  assert.equal(compression.selectEncoding("gzip;q=0, br", "text/plain"), "br");
  assert.equal(compression.selectEncoding("gzip;q=0", "text/plain"), "");
  assert.equal(compression.selectEncoding("*;q=0.5", "application/json"), "br");
  assert.equal(compression.selectEncoding("gzip", "image/png"), "");
  assert.equal(compression.isCompressibleType("application/problem+json; charset=utf-8"), true);
  assert.equal(compression.isCompressibleType("image/svg+xml"), true);
  assert.equal(compression.isCompressibleType("application/octet-stream"), false);
  assert.equal(compression.variantEtag('"abc"', "gzip"), '"abc-gzip"');
  assert.equal(compression.varyValue("Origin"), "Origin, Accept-Encoding");
  assert.equal(compression.varyValue("Accept-Encoding"), "Accept-Encoding");
});

test("压缩结果缓存命中且小响应不进入缓存", () => {
  compression.clearCache();
  const body = "压缩测试内容".repeat(500);
  const first = compression.encodeBody(body, "gzip");
  const second = compression.encodeBody(body, "gzip");
  assert.ok(Buffer.isBuffer(first));
  assert.equal(second, first);
  assert.equal(compression.encodeBody("短内容", "gzip"), null);
  assert.equal(compression.encodeBody(body, ""), null);
  compression.clearCache();
});
