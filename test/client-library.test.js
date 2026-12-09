"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "..", "client-library.js"), "utf8");

function mount() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://docs.test/", runScripts: "outside-only" });
  dom.window.eval(source);
  return dom;
}

test("收藏与最近浏览持久化并去重", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const library = window.DocsKitLibrary;
    library.recordVisit({ path: "guide/a.md", title: "A" });
    library.recordVisit({ path: "guide/b.md", title: "B" });
    library.recordVisit({ path: "guide/a.md", title: "A2" });
    assert.deepEqual(Array.from(library.listRecent(), (item) => item.path), ["guide/a.md", "guide/b.md"]);
    assert.equal(library.listRecent()[0].title, "A2");
    assert.equal(library.toggleFavorite({ path: "guide/a.md", title: "A" }), true);
    assert.equal(library.isFavorite("guide/a.md"), true);
    assert.equal(library.toggleFavorite({ path: "guide/a.md", title: "A" }), false);
    assert.equal(library.isFavorite("guide/a.md"), false);
  } finally { dom.window.close(); }
});

test("顶栏入口展示收藏与最近浏览并可导航", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const navigated = [];
    window.DocsKitNavigate = (documentPath) => navigated.push(documentPath);
    window.DocsKitLibrary.recordVisit({ path: "guide/a.md", title: "最近文档" });
    window.DocsKitLibrary.toggleFavorite({ path: "guide/b.md", title: "收藏文档" });
    const actions = window.document.createElement("div");
    window.document.body.append(actions);
    window.DocsKitLibrary.renderTopbar(actions);
    const trigger = actions.querySelector('[data-action="open-library"]');
    assert.ok(trigger);
    trigger.click();
    const panel = window.document.querySelector(".library-panel");
    assert.equal(panel.hidden, false);
    assert.match(panel.textContent, /收藏文档/);
    assert.match(panel.textContent, /最近文档/);
    panel.querySelector('[data-library-list="favorites"] .library-item__main').click();
    assert.deepEqual(navigated, ["guide/b.md"]);
    assert.equal(panel.hidden, true);
  } finally { dom.window.close(); }
});

test("文档操作按钮切换收藏状态", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const actions = window.document.createElement("div");
    window.document.body.append(actions);
    window.DocsKitLibrary.renderActions(actions, { path: "guide/a.md", title: "文档 A" });
    const button = actions.querySelector('[data-action="toggle-favorite"]');
    assert.equal(button.getAttribute("aria-label"), "收藏文档");
    button.click();
    assert.equal(window.DocsKitLibrary.isFavorite("guide/a.md"), true);
    assert.equal(button.classList.contains("is-active"), true);
    assert.equal(button.getAttribute("aria-label"), "取消收藏");
    button.click();
    assert.equal(window.DocsKitLibrary.isFavorite("guide/a.md"), false);
    assert.equal(button.classList.contains("is-active"), false);
  } finally { dom.window.close(); }
});
