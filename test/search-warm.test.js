"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildSearchFields } = require("../content-search");
const { searchDocuments, warmSearchIndex, createSearchIndex } = require("../search-core");

function makeDocument(index, options = {}) {
  const body = `# 文档 ${index}\n\n## 正文\n\n搜索关键词 target${index % 5} 与其他内容。`;
  return {
    path: `doc-${index}.md`,
    title: `文档 ${index}`,
    description: "摘要",
    hidden: options.hidden === true,
    ...buildSearchFields(body, `doc-${index}.md`)
  };
}

function makeDocuments(count, options = {}) {
  return Array.from({ length: count }, (_, index) => makeDocument(index, options));
}

test("预热索引分片构建后查询结果与同步构建一致", async () => {
  const documents = makeDocuments(320);
  const direct = searchDocuments(documents, "target3", { limit: 100 });
  const index = await warmSearchIndex(documents);
  assert.equal(index.ready, true);
  assert.deepEqual(searchDocuments(documents, "target3", { limit: 100 }), direct);
  // 同一数组重复预热直接复用已就绪索引。
  assert.equal(await warmSearchIndex(documents), index);
});

test("预热未完成时同步查询会补完索引，且不产生重复构建", async () => {
  const documents = makeDocuments(400);
  const warming = warmSearchIndex(documents);
  const during = searchDocuments(documents, "target1", { limit: 50 });
  const finished = await warming;
  assert.equal(finished.ready, true);
  assert.deepEqual(searchDocuments(documents, "target1", { limit: 50 }), during);
  // 重复调用预热返回同一索引，结果保持稳定。
  assert.equal(await warmSearchIndex(documents), finished);
});

test("文档字段变化后预热和查询都会重建索引", async () => {
  const documents = makeDocuments(160);
  const before = searchDocuments(documents, "target2", { limit: 20 });
  assert.ok(before.length > 0);
  documents[0].title = "全新的标题";
  documents[0].sections = [{ id: "新章节", title: "", text: "target0 新内容", code: "" }];
  const rebuilt = await warmSearchIndex(documents);
  assert.equal(rebuilt.ready, true);
  const hit = searchDocuments(documents, "target0", { limit: 100 });
  const updated = hit.find((result) => result.path === "doc-0.md");
  assert.ok(updated);
  assert.equal(updated.title, "全新的标题");
  assert.equal(updated.hash, "#新章节");
});

test("隐藏文档不进入索引统计，也不会被检索到", async () => {
  const documents = makeDocuments(20);
  documents.push({ ...makeDocument(99), hidden: true, path: "hidden.md" });
  const index = createSearchIndex(documents);
  assert.equal(index.stats.totalDocs, 20);
  assert.deepEqual(searchDocuments(documents, "hidden"), []);
  assert.equal(searchDocuments(documents, "target0").some((result) => result.path === "hidden.md"), false);
});
