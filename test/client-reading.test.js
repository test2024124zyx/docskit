"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "..", "client-reading.js"), "utf8");

function mount() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://docs.test/", runScripts: "outside-only" });
  dom.window.eval(source);
  return dom;
}

test("阅读偏好从 localStorage 恢复字号与代码换行", () => {
  const dom = mount();
  try {
    const { window } = dom;
    window.localStorage.setItem("docs-reading-font-size", "18");
    window.localStorage.setItem("docs-code-wrap", "true");
    window.DocsKitReading.init();
    assert.equal(window.document.documentElement.style.getPropertyValue("--reading-font-size"), "18px");
    assert.equal(window.document.body.classList.contains("code-wrap"), true);
  } finally { dom.window.close(); }
});

test("字号限制在允许范围内并持久化，代码换行可切换", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const reading = window.DocsKitReading;
    assert.equal(reading.setFontSize(99), 20);
    assert.equal(window.localStorage.getItem("docs-reading-font-size"), "20");
    assert.equal(reading.setFontSize(1), 14);
    assert.equal(window.localStorage.getItem("docs-reading-font-size"), "14");
    assert.equal(reading.setCodeWrap(true), true);
    assert.equal(window.document.body.classList.contains("code-wrap"), true);
    assert.equal(reading.setCodeWrap(false), false);
    assert.equal(window.document.body.classList.contains("code-wrap"), false);
  } finally { dom.window.close(); }
});

test("阅读设置面板切换主题、字号与代码换行", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const calls = [];
    window.DocsKitTheme = {
      mode: () => "light",
      set: (theme) => calls.push(["set", theme]),
      followSystem: () => calls.push(["system"])
    };
    const actions = window.document.createElement("div");
    window.document.body.append(actions);
    window.DocsKitReading.renderTopbar(actions);
    const trigger = actions.querySelector('[data-action="open-reading-settings"]');
    assert.ok(trigger);
    trigger.click();
    const panel = window.document.querySelector(".reading-panel");
    assert.equal(panel.hidden, false);
    panel.querySelector('[data-theme-mode="dark"]').click();
    panel.querySelector('[data-theme-mode="system"]').click();
    assert.deepEqual(calls, [["set", "dark"], ["system"]]);
    const before = window.DocsKitReading.getFontSize();
    panel.querySelector('[data-font-step="1"]').click();
    assert.equal(window.DocsKitReading.getFontSize(), before + 1);
    assert.equal(panel.querySelector(".reading-panel__font-value").textContent, String(before + 1));
    const wrap = panel.querySelector(".reading-panel__toggle input");
    wrap.checked = true;
    wrap.dispatchEvent(new window.Event("change", { bubbles: true }));
    assert.equal(window.document.body.classList.contains("code-wrap"), true);
    panel.querySelector(".reading-panel__close").click();
    assert.equal(panel.hidden, true);
  } finally { dom.window.close(); }
});
