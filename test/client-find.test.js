"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "..", "client-find.js"), "utf8");

function mount() {
  const dom = new JSDOM(`<!doctype html><html><body><article><div class="markdown-body">
    <p>安装指南</p><p>如何安装依赖</p><p>其他内容</p>
  </div></article></body></html>`, { url: "https://docs.test/", runScripts: "outside-only" });
  dom.window.eval(source);
  return dom;
}

test("文内查找高亮匹配并支持前后切换", () => {
  const dom = mount();
  try {
    const { window } = dom;
    window.DocsKitFind.open();
    const input = window.document.querySelector(".find-bar input");
    input.value = "安装";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    const marks = window.document.querySelectorAll("mark.find-highlight");
    assert.equal(marks.length, 2);
    assert.equal(window.document.querySelector(".find-bar__count").textContent, "1/2");
    window.document.querySelector('.find-bar button[aria-label="下一个匹配"]').click();
    assert.equal(window.document.querySelector(".find-bar__count").textContent, "2/2");
    window.DocsKitFind.close();
    assert.equal(window.document.querySelector(".find-bar").hidden, true);
    assert.equal(window.document.querySelectorAll("mark.find-highlight").length, 0);
  } finally { dom.window.close(); }
});

test("文档操作区提供查找入口，快捷键可打开查找", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const actions = window.document.createElement("div");
    window.document.body.append(actions);
    window.DocsKitFind.renderAction(actions);
    const button = actions.querySelector('[data-action="open-find"]');
    assert.ok(button);
    button.click();
    assert.equal(window.document.querySelector(".find-bar").hidden, false);
    window.DocsKitFind.close();
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "F", ctrlKey: true, shiftKey: true, bubbles: true }));
    assert.equal(window.document.querySelector(".find-bar").hidden, false);
  } finally { dom.window.close(); }
});
