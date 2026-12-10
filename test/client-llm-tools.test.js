"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "..", "client-llm-tools.js"), "utf8");
const OPTIONS = {
  llmsUrl: "/docs/llms.txt",
  llmsFullUrl: "/docs/llms-full.txt",
  skillInstallUrl: "/docs/skills/install.md",
  skillArchiveUrl: "/docs/docskit-doc-writing.zip"
};

function mount(options = OPTIONS) {
  const dom = new JSDOM("<!doctype html><html><body><div id=\"actions\"></div></body></html>", {
    url: "https://docs.test/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  dom.window.iconSvg = (name, className) => `<svg class="${className || ""}" data-icon="${name}" aria-hidden="true"></svg>`;
  dom.window.eval(source);
  const actions = dom.window.document.getElementById("actions");
  dom.window.DocsKitLlmTools.renderTopbar(actions, options);
  return { dom, window: dom.window, actions };
}

function items(window) {
  return Array.from(window.document.querySelectorAll('.llm-tools-panel [role="menuitem"]'));
}

test("LLM 工具菜单聚合 llms 索引、全文和写作 Skill", () => {
  const { dom, window, actions } = mount();
  try {
    const trigger = actions.querySelector('[data-action="open-llm-tools"]');
    assert.ok(trigger);
    assert.equal(trigger.getAttribute("aria-haspopup"), "menu");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.ok(trigger.querySelector('[data-icon="sparkles"]'));
    trigger.click();
    const panel = window.document.querySelector(".llm-tools-panel");
    assert.equal(panel.hidden, false);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(window.document.activeElement, items(window)[0]);
    const links = items(window);
    assert.equal(links.length, 4);
    assert.equal(links[0].getAttribute("href"), "/docs/llms.txt");
    assert.equal(links[1].getAttribute("href"), "/docs/llms-full.txt");
    assert.equal(links[2].getAttribute("href"), "/docs/skills/install.md");
    assert.equal(links[3].getAttribute("href"), "/docs/docskit-doc-writing.zip");
    assert.equal(links[0].getAttribute("target"), "_blank");
    assert.equal(links[2].getAttribute("target"), "_blank");
    assert.equal(links[3].hasAttribute("download"), true);
    assert.deepEqual(links.map((link) => link.querySelector(".llm-tools-item__icon [data-icon]").dataset.icon), [
      "list", "book-open", "graduation-cap", "download"
    ]);
  } finally { dom.window.close(); }
});

test("LLM 工具菜单支持键盘导航、Esc 和点击外部关闭", () => {
  const { dom, window, actions } = mount();
  try {
    const trigger = actions.querySelector('[data-action="open-llm-tools"]');
    trigger.click();
    const panel = window.document.querySelector(".llm-tools-panel");
    const links = items(window);
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert.equal(window.document.activeElement, links[1]);
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "End", bubbles: true }));
    assert.equal(window.document.activeElement, links[3]);
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    assert.equal(window.document.activeElement, links[0]);
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(panel.hidden, true);
    assert.equal(window.document.activeElement, trigger);

    trigger.click();
    window.document.body.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    assert.equal(panel.hidden, true);

    trigger.click();
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    assert.equal(panel.hidden, true);
  } finally { dom.window.close(); }
});

test("未传入地址时使用默认 llms 与 Skill 路径，重复渲染不产生重复菜单", () => {
  const { dom, window, actions } = mount({});
  try {
    const links = window.document.querySelectorAll('.llm-tools-panel [role="menuitem"]');
    assert.deepEqual(Array.from(links, (link) => link.getAttribute("href")), [
      "/llms.txt", "/llms-full.txt", "/skills/install.md", "/docskit-doc-writing.zip"
    ]);
    window.DocsKitLlmTools.renderTopbar(actions, OPTIONS);
    assert.equal(window.document.querySelectorAll(".llm-tools-panel").length, 1);
    assert.equal(actions.querySelectorAll('[data-action="open-llm-tools"]').length, 1);
  } finally { dom.window.close(); }
});
