"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "..", "client-reading.js"), "utf8");
const delay = (time = 10) => new Promise((resolve) => setTimeout(resolve, time));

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

test("设置面板切换主题、字号与代码换行", () => {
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

test("设置面板显示版本并可从 GitHub 检查更新", async () => {
  const dom = mount();
  try {
    const { window } = dom;
    const actions = window.document.createElement("div");
    window.document.body.append(actions);
    const requested = [];
    window.fetch = async (url) => {
      requested.push(String(url));
      return { ok: true, status: 200, json: async () => [{ name: "v1.2.1" }, { name: "v1.3.0" }] };
    };
    window.DocsKitReading.renderTopbar(actions, {
      version: "v1.3.0",
      repository: { owner: "test2024124zyx", repo: "docskit" }
    });
    actions.querySelector('[data-action="open-reading-settings"]').click();
    const panel = window.document.querySelector(".reading-panel");
    assert.equal(panel.getAttribute("aria-label"), "设置");
    assert.equal(panel.querySelector(".reading-panel__version-current").textContent, "v1.3.0");
    const check = panel.querySelector(".reading-panel__version-check");
    const status = panel.querySelector(".reading-panel__version-status");
    const link = panel.querySelector(".reading-panel__version-link");
    assert.equal(check.disabled, false);

    check.click();
    await delay();
    assert.match(status.textContent, /已是最新版本/);
    assert.match(requested[0], /api\.github\.com\/repos\/test2024124zyx\/docskit\/tags/);
    assert.equal(link.hidden, false);
    assert.match(link.href, /github\.com\/test2024124zyx\/docskit\/tags$/);

    window.fetch = async () => ({ ok: true, status: 200, json: async () => [{ name: "v1.2.1" }, { name: "v1.4.0" }] });
    check.click();
    await delay();
    assert.match(status.textContent, /发现新版本 v1\.4\.0/);
    assert.equal(status.classList.contains("is-update"), true);

    window.fetch = async () => ({ ok: false, status: 403, json: async () => ({}) });
    check.click();
    await delay();
    assert.match(status.textContent, /过于频繁/);
    assert.equal(status.classList.contains("is-error"), true);
  } finally { dom.window.close(); }
});

test("未配置 GitHub 仓库时保留版本展示并禁用检查", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const actions = window.document.createElement("div");
    window.document.body.append(actions);
    window.DocsKitReading.renderTopbar(actions, { version: "v1.0.0" });
    actions.querySelector('[data-action="open-reading-settings"]').click();
    const panel = window.document.querySelector(".reading-panel");
    assert.equal(panel.querySelector(".reading-panel__version-current").textContent, "v1.0.0");
    assert.equal(panel.querySelector(".reading-panel__version-check").disabled, true);
    assert.match(panel.querySelector(".reading-panel__version-status").textContent, /未配置 GitHub 仓库/);
  } finally { dom.window.close(); }
});

test("版本号按语义版本比较并支持预发布", () => {
  const dom = mount();
  try {
    const reading = dom.window.DocsKitReading;
    assert.equal(reading.compareVersions(reading.parseVersion("v1.10.0"), reading.parseVersion("v1.9.9")), 1);
    assert.equal(reading.compareVersions(reading.parseVersion("1.0.0"), reading.parseVersion("1.0.0-rc.1")), 1);
    assert.equal(reading.compareVersions(reading.parseVersion("1.0.0-rc.1"), reading.parseVersion("1.0.0-rc.2")), -1);
    assert.equal(reading.parseVersion("dev"), null);
  } finally { dom.window.close(); }
});
