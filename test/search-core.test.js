"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const search = require("../search-core");

function document(path, title, text, extra = {}) {
  return {
    path,
    title,
    description: "",
    searchText: search.normalizeSearchText(`${title}\n${text}`),
    sections: [{ id: "section", title, text, code: "" }],
    ...extra
  };
}

test("中文查询使用分词器切词并归一化全角字符", () => {
  const tokens = search.tokenizeQuery("安装依赖");
  assert.ok(tokens.includes("安装"));
  assert.ok(tokens.includes("依赖"));
  assert.equal(search.normalizeSearchText("ＡＰＩ　安装"), "api 安装");
  assert.deepEqual(search.tokenizeQuery("，。！"), []);
});

test("多词查询允许部分匹配，并标记结果", () => {
  const documents = [
    document("both.md", "安装依赖", "安装过程需要依赖"),
    document("install.md", "安装", "安装说明"),
    document("unrelated.md", "其他", "无关内容")
  ];
  const results = search.searchDocuments(documents, "安装依赖");
  const both = results.find((item) => item.path === "both.md");
  const install = results.find((item) => item.path === "install.md");
  assert.ok(both);
  assert.equal(both.partial, false);
  assert.ok(install);
  assert.equal(install.partial, true);
  assert.equal(results.some((item) => item.path === "unrelated.md"), false);
  // 完整匹配排在部分匹配之前。
  assert.ok(results.indexOf(both) < results.indexOf(install));
});

test("三词查询命中不足一半时不会产生噪声结果", () => {
  const documents = [document("only.md", "安装", "只有安装")];
  assert.deepEqual(search.searchDocuments(documents, "安装 依赖 部署"), []);
});

test("搜索支持 offset/limit 分页并保持稳定顺序", () => {
  const documents = Array.from({ length: 5 }, (_, index) => document(`doc-${index}.md`, `接口 ${index}`, "接口说明"));
  const first = search.searchDocuments(documents, "接口", { limit: 2, offset: 0 });
  const second = search.searchDocuments(documents, "接口", { limit: 2, offset: 2 });
  assert.equal(first.length, 2);
  assert.equal(second.length, 2);
  assert.deepEqual(first.map((item) => item.path), ["doc-0.md", "doc-1.md"]);
  assert.deepEqual(second.map((item) => item.path), ["doc-2.md", "doc-3.md"]);
  assert.equal(search.searchDocuments(documents, "接口", { limit: 2, offset: 10 }).length, 0);
});

test("摘要围绕命中词生成", () => {
  const result = search.searchDocuments([document("guide.md", "安装", "前面一段很长的说明，然后提到安装步骤")], "安装")[0];
  assert.match(result.snippet, /安装/);
  assert.match(result.hash, /^#section$/);
});

test("同义词扩展可以命中替代词", () => {
  const documents = [document("deploy.md", "部署指南", "如何部署服务")];
  const results = search.searchDocuments(documents, "安装", { synonyms: { "安装": ["部署"] } });
  assert.equal(results.length, 1);
  assert.equal(results[0].path, "deploy.md");
  assert.equal(results[0].partial, false);
});

test("目录过滤只返回指定目录下的文档", () => {
  const documents = [document("guide/a.md", "指南", "内容"), document("api/b.md", "接口", "内容"), document("root.md", "首页", "内容")];
  const results = search.searchDocuments(documents, "内容", { dir: "guide" });
  assert.deepEqual(results.map((item) => item.path), ["guide/a.md"]);
  assert.deepEqual(search.searchDocuments(documents, "内容", { dir: "missing" }), []);
});
