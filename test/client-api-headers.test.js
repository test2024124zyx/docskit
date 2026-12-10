"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const api = require("../client-api-headers");

function createWindow() {
  return new JSDOM("<!doctype html><html><body></body></html>", { url: "https://docs.test/api", pretendToBeVisual: true }).window;
}

test("自定义请求头按文档保存在当前浏览器会话", () => {
  const window = createWindow();
  const state = api.createState({ window, documentPath: "guide/api.md" });
  assert.equal(state.entries.length, 0);
  state.addEntry({ name: "X-Tenant-Id", value: "team-a" });
  state.addEntry({ name: "Authorization", value: "Bearer token" });
  const restored = api.createState({ window, documentPath: "guide/api.md" });
  assert.deepEqual(restored.entries.map(({ name, value, enabled }) => ({ name, value, enabled })), [
    { name: "X-Tenant-Id", value: "team-a", enabled: true },
    { name: "Authorization", value: "Bearer token", enabled: true }
  ]);
  // 不同 API 文档的请求头互不影响。
  assert.equal(api.createState({ window, documentPath: "guide/other.md" }).entries.length, 0);
  restored.clear();
  assert.equal(api.createState({ window, documentPath: "guide/api.md" }).entries.length, 0);
});

test("发送前过滤禁用项、保留头、非法名称和非法值", () => {
  const entries = [
    { name: "Authorization", value: "Bearer old", enabled: true },
    { name: "authorization", value: "Bearer new", enabled: true },
    { name: "X-Disabled", value: "secret", enabled: false },
    { name: "Host", value: "evil.test", enabled: true },
    { name: "Cookie", value: "a=b", enabled: true },
    { name: "X-Docskit-Target-Url", value: "https://evil.test", enabled: true },
    { name: "Bad Name", value: "x", enabled: true },
    { name: "X-Newline", value: "a\r\nb", enabled: true },
    { name: "X-Chinese", value: "中文", enabled: true },
    { name: "Accept", value: "application/json", enabled: true }
  ];
  const headers = api.toRequestHeaders(entries);
  assert.deepEqual(Object.fromEntries(headers.map(({ name, value }) => [name.toLowerCase(), value])), {
    authorization: "Bearer new",
    accept: "application/json"
  });
  assert.match(api.validateEntry({ name: "Cookie", value: "a=b" }), /Cookie/);
  assert.match(api.validateEntry({ name: "Bad Name", value: "x" }), /名称/);
  assert.match(api.validateEntry({ name: "X-Test", value: "a\nb" }), /换行/);
  assert.equal(api.validateEntry({ name: "Authorization", value: "Bearer token" }), "");
});

test("合并请求头时不区分大小写覆盖同名头", () => {
  const merged = api.mergeHeaders(
    { Authorization: "Bearer old", Accept: "application/json" },
    [
      { name: "authorization", value: "Bearer new", enabled: true },
      { name: "X-Tenant-Id", value: "team-a", enabled: true }
    ]
  );
  assert.deepEqual(merged, {
    Accept: "application/json",
    authorization: "Bearer new",
    "X-Tenant-Id": "team-a"
  });
  const request = { url: "https://api.test/items", headers: { "X-Test": "old" } };
  const patched = api.mergeRequestHeaders(request, [{ name: "x-test", value: "new", enabled: true }]);
  assert.deepEqual(patched.headers, { "x-test": "new" });
  assert.deepEqual(request.headers, { "X-Test": "old" });
  const mapRequest = new Map([["url", "https://api.test/items"], ["headers", new Map([["Authorization", "old"]])]]);
  const mapPatched = api.mergeRequestHeaders(mapRequest, [{ name: "Authorization", value: "Bearer new", enabled: true }]);
  assert.equal(mapPatched.get("headers").Authorization, "Bearer new");
  // Swagger UI 请求对象使用 Immutable Map，必须保持 size/entries 等接口。
  const immutableMap = (initial) => {
    const store = new Map(initial);
    return {
      get size() { return store.size; },
      get key() { return store.get("key"); },
      get(target) { return store.get(target); },
      set(target, value) { const next = new Map(store); next.set(target, value); return immutableMap(next); },
      delete(target) { const next = new Map(store); next.delete(target); return immutableMap(next); },
      keySeq() { return { toArray: () => Array.from(store.keys()) }; },
      toJS() { return Object.fromEntries(store); },
      entries() { return store.entries(); }
    };
  };
  const immutableRequest = immutableMap([
    ["url", "https://api.test/items"],
    ["headers", immutableMap([["Authorization", "old"], ["Accept", "application/json"]])]
  ]);
  const immutablePatched = api.mergeRequestHeaders(immutableRequest, [{ name: "authorization", value: "Bearer new", enabled: true }]);
  assert.equal(immutablePatched.get("headers").get("authorization"), "Bearer new");
  assert.equal(immutablePatched.get("headers").get("Accept"), "application/json");
  assert.equal(immutablePatched.get("headers").size, 2);
  assert.deepEqual([...immutablePatched.get("headers").entries()], [["Accept", "application/json"], ["authorization", "Bearer new"]]);
});

test("请求头编辑器支持添加、编辑、启停、显隐和删除", () => {
  const window = createWindow();
  const state = api.createState({ window, documentPath: "api.md" });
  const editor = api.createEditor({ window, state });
  window.document.body.append(editor.element);
  try {
    const panel = editor.element.querySelector(".api-headers__panel");
    const toggle = editor.element.querySelector(".api-headers__toggle");
    assert.equal(panel.hidden, true);
    toggle.click();
    assert.equal(panel.hidden, false);
    assert.equal(toggle.getAttribute("aria-expanded"), "true");

    editor.element.querySelector(".api-headers__add").click();
    let row = editor.element.querySelector(".api-header-row");
    const name = row.querySelector(".api-header-row__name");
    const value = row.querySelector(".api-header-row__value");
    name.value = "Authorization";
    name.dispatchEvent(new window.Event("input", { bubbles: true }));
    value.value = "Bearer secret";
    value.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(state.entries[0].name, "Authorization");
    assert.equal(state.entries[0].value, "Bearer secret");
    assert.equal(editor.element.querySelector(".api-headers__count").textContent, "1");

    const reveal = row.querySelector(".api-header-row__reveal");
    assert.equal(value.type, "password");
    reveal.click();
    assert.equal(value.type, "text");
    assert.equal(reveal.getAttribute("aria-pressed"), "true");
    reveal.click();
    assert.equal(value.type, "password");

    const enabled = row.querySelector('input[type="checkbox"]');
    enabled.checked = false;
    enabled.dispatchEvent(new window.Event("change", { bubbles: true }));
    assert.equal(state.entries[0].enabled, false);
    assert.equal(editor.element.querySelector(".api-headers__count").textContent, "0");

    row.querySelector(".api-header-row__remove").click();
    assert.equal(state.entries.length, 0);
    assert.ok(editor.element.querySelector(".api-headers__empty"));
  } finally {
    editor.destroy();
    editor.element.remove();
  }
});

test("快捷添加认证头并在保留头上显示校验错误", () => {
  const window = createWindow();
  const state = api.createState({ window, documentPath: "api.md" });
  const editor = api.createEditor({ window, state });
  window.document.body.append(editor.element);
  try {
    editor.element.querySelector(".api-headers__toggle").click();
    editor.element.querySelector('[data-preset="authorization"]').click();
    assert.equal(state.entries[0].name, "Authorization");
    editor.element.querySelector('[data-preset="api-key"]').click();
    assert.equal(state.entries[1].name, "X-API-Key");

    const row = editor.element.querySelector(".api-header-row");
    const name = row.querySelector(".api-header-row__name");
    name.value = "Cookie";
    name.dispatchEvent(new window.Event("input", { bubbles: true }));
    const error = row.querySelector(".api-header-row__error");
    assert.equal(error.hidden, false);
    assert.match(error.textContent, /Cookie/);
    assert.equal(editor.element.querySelector(".api-headers__count").textContent, "1");
  } finally {
    editor.destroy();
    editor.element.remove();
  }
});

test("会话存储不可用时仍保留页面内请求头，并限制数量和长度", () => {
  const window = createWindow();
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    value: { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } }
  });
  const state = api.createState({ window, documentPath: "api.md" });
  state.addEntry({ name: "X-Test", value: "1" });
  assert.equal(state.entries.length, 1);
  assert.equal(api.toRequestHeaders(state.entries).length, 1);
  while (state.entries.length < api.MAX_HEADERS) state.addEntry({ name: `X-Test-${state.entries.length}`, value: "1" });
  assert.equal(state.addEntry({ name: "X-Overflow", value: "1" }), null);
  assert.equal(state.entries.length, api.MAX_HEADERS);
  // 超长值不会进入实际请求。
  const tooLong = "a".repeat(api.MAX_VALUE_LENGTH + 1);
  assert.equal(api.toRequestHeaders([{ name: "X-Long", value: tooLong, enabled: true }]).length, 0);
});
