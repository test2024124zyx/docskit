"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  MAX_NAVIGATION_CHILDREN, MAX_NAVIGATION_NODES, MAX_DOCUMENT_COUNT, mergeConfig
} = require("../server-config");
const { scanDocuments, scanFilesystemSignature, createTree } = require("../server");

test("默认上限为 5000 篇，扫描和导航树接受上限并拒绝第 5001 篇", { timeout: 60000 }, async () => {
  assert.equal(MAX_DOCUMENT_COUNT, 5000);
  assert.equal(MAX_NAVIGATION_CHILDREN, 200);
  assert.equal(MAX_NAVIGATION_NODES, 6000);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "docskit-limit-"));
  try {
    // 分成 25 个目录，每个目录 200 篇，满足每节点 200 个子节点的限制。
    for (let start = 0; start < MAX_DOCUMENT_COUNT; start += 50) {
      await Promise.all(Array.from({ length: Math.min(50, MAX_DOCUMENT_COUNT - start) }, (_, offset) => {
        const index = start + offset;
        const extension = index % 2 === 0 ? "md" : "markdown";
        const directory = path.join(root, `dir-${String(Math.floor(index / 200)).padStart(2, "0")}`);
        return fs.mkdir(directory, { recursive: true })
          .then(() => fs.writeFile(path.join(directory, `doc-${index}.${extension}`), `# 文档 ${index}\n`, "utf8"));
      }));
    }
    const { documents, directoryMetadata } = await scanDocuments(root);
    const config = mergeConfig({});
    assert.equal(documents.length, MAX_DOCUMENT_COUNT);
    const tree = createTree(documents, config, directoryMetadata);
    assert.equal(tree.length, 25);
    assert.equal(tree.reduce((sum, directory) => sum + directory.children.length, 0), MAX_DOCUMENT_COUNT);
    assert.ok(await scanFilesystemSignature(root));

    await fs.writeFile(path.join(root, "overflow.md"), "# 超限文档\n", "utf8");
    const isLimitError = (error) => error.statusCode === 422 && new RegExp(`Markdown 文档数量超过上限 ${MAX_DOCUMENT_COUNT} 篇`).test(error.message);
    await assert.rejects(() => scanDocuments(root), isLimitError);
    await assert.rejects(() => scanFilesystemSignature(root), isLimitError);
    assert.throws(() => createTree([
      ...documents,
      { ...documents[0], path: "overflow.md" }
    ], config, directoryMetadata), isLimitError);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

function documentAt(pathValue, index = 0) {
  return {
    path: pathValue, title: `文档 ${index}`, description: "", order: index,
    updatedAt: "2026-01-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z",
    createdAtMs: index + 1, icon: ""
  };
}

test("导航树限制每个目录最多 200 个直接子节点", () => {
  const config = mergeConfig({});
  const documents = Array.from({ length: MAX_NAVIGATION_CHILDREN + 1 }, (_, index) =>
    documentAt(`group/doc-${index}.md`, index)
  );
  assert.throws(() => createTree(documents, config), new RegExp(`目录直接子节点数量超过上限 ${MAX_NAVIGATION_CHILDREN}`));
});

test("导航树最多 6000 个可见节点，超出全部拒绝", () => {
  const config = mergeConfig({});
  // 16 个一级目录 × 187 个子目录，共 6000 个可见节点（目录 + 文档）。
  const documents = [];
  for (let top = 0; top < 16; top += 1) {
    for (let child = 0; child < 187; child += 1) {
      documents.push(documentAt(`top-${top}/sub-${child}/doc.md`, documents.length));
    }
  }
  const tree = createTree(documents, config);
  assert.equal(tree.length, 16);
  documents.push(documentAt("top-0/sub-0/overflow.md", documents.length));
  assert.throws(() => createTree(documents, config), new RegExp(`导航节点数量超过上限 ${MAX_NAVIGATION_NODES}`));
});
