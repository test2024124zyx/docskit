"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const operations = require("../client-api-operations");

function createHarness() {
  const dom = new JSDOM(`<main><section class="api-reference" id="api"><div class="opblock-tag-section">
    <h3 class="opblock-tag">文档</h3>
    <div class="opblock"><div class="opblock-summary"><span class="opblock-summary-method">GET</span><span class="opblock-summary-path" data-path="/users"></span></div><div class="opblock-body">GET 内容</div></div>
    <div class="opblock"><div class="opblock-summary"><span class="opblock-summary-method">POST</span><span class="opblock-summary-path" data-path="/users"></span></div><div class="opblock-body">POST 内容</div></div>
  </div></section></main>`, { url: "https://docs.test/", pretendToBeVisual: true });
  return { window: dom.window, container: dom.window.document.getElementById("api"), dom };
}

test("接口切换器只展示当前选中的接口", () => {
  const { window, container } = createHarness();
  const tools = operations.create({ window, container, documentPath: "api.md" });
  try {
    tools.start();
    const switcher = container.previousElementSibling;
    assert.ok(switcher?.classList.contains("api-operation-switcher"));
    const select = switcher.querySelector("select");
    assert.equal(select.options.length, 2);
    const blocks = Array.from(container.querySelectorAll(".opblock"));
    assert.deepEqual(blocks.map((block) => block.hidden), [false, true]);
    select.value = "POST /users";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    assert.deepEqual(blocks.map((block) => block.hidden), [true, false]);
  } finally {
    tools.unmount();
    assert.equal(container.previousElementSibling, null);
    assert.equal(container.nextElementSibling, null);
    window.close();
  }
});

test("保存的响应在结果卡片中展示并可按接口切换、清除", () => {
  const { window, container } = createHarness();
  operations.saveResult(window, "api.md", "GET", "/users", {
    status: 200,
    statusText: "OK",
    durationMs: 12,
    savedAt: Date.now(),
    headers: [["content-type", "application/json"]],
    body: '{"ok":true}',
    truncated: false
  });
  const tools = operations.create({ window, container, documentPath: "api.md" });
  try {
    tools.start();
    const card = container.nextElementSibling;
    assert.equal(card.hidden, false);
    assert.equal(card.tagName, "DETAILS");
    assert.equal(card.open, false);
    assert.match(card.textContent, /200 OK/);
    assert.match(card.textContent, /请求：GET \/users/);
    assert.match(card.textContent, /请求头/);
    assert.match(card.textContent, /响应头/);
    assert.match(card.textContent, /"ok": true/);
    const select = container.previousElementSibling.querySelector("select");
    select.value = "POST /users";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    assert.equal(card.hidden, true);
    select.value = "GET /users";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
    assert.equal(card.hidden, false);
    card.querySelector(".api-result-card__clear").click();
    assert.equal(card.hidden, true);
    assert.equal(operations.loadResult(window, "api.md", "GET", "/users"), null);
  } finally {
    tools.unmount();
    window.close();
  }
});

test("记录响应时截断超长正文并过滤 Set-Cookie", async () => {
  const { window } = createHarness();
  try {
    const body = "x".repeat(operations.MAX_BODY_CHARS + 10);
    const response = new Response(body, { status: 201, statusText: "Created", headers: { "Content-Type": "text/plain", "Set-Cookie": "session=1" } });
    await operations.recordResponse(window, {
      documentPath: "api.md",
      method: "post",
      url: "https://api.test/users?x=1",
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      requestHeaders: [["Authorization", "Bearer secret"], ["Content-Type", "application/json"]],
      response,
      durationMs: 9
    });
    const result = operations.loadResult(window, "api.md", "POST", "/users");
    assert.equal(result.status, 201);
    assert.equal(result.method, "POST");
    assert.equal(result.url, "https://api.test/users?x=1");
    assert.equal(result.body.length, operations.MAX_BODY_CHARS);
    assert.equal(result.truncated, true);
    assert.deepEqual(result.headers.map(([name]) => name.toLowerCase()), ["content-type"]);
    assert.deepEqual(result.requestHeaders, [["Content-Type", "application/json"]]);
    assert.equal(result.durationMs, 9);
  } finally {
    window.close();
  }
});

test("localStorage 不可用时保存和读取自动降级", () => {
  const { window } = createHarness();
  try {
    Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new Error("denied"); } });
    assert.equal(operations.saveResult(window, "api.md", "GET", "/users", { status: 200 }), false);
    assert.equal(operations.loadResult(window, "api.md", "GET", "/users"), null);
    assert.doesNotThrow(() => operations.clearResult(window, "api.md", "GET", "/users"));
  } finally {
    window.close();
  }
});

test("Base URL 输入框保存历史并拒绝白名单外地址", () => {
  const { window, container } = createHarness();
  const baseUrlState = { value: "" };
  const tools = operations.create({
    window,
    container,
    documentPath: "api.md",
    baseUrlState,
    defaultBaseUrl: "https://docs.test",
    allowedOrigins: new Set(["https://docs.test", "https://api.test"])
  });
  try {
    tools.start();
    const toolbar = container.previousElementSibling;
    const input = toolbar.querySelector(".api-base-url__input");
    assert.equal(input.value, "https://docs.test");
    const pressEnter = () => input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    input.value = "https://api.test/v2/";
    pressEnter();
    assert.equal(baseUrlState.value, "https://api.test/v2");
    assert.equal(window.localStorage.getItem("docskit-api-base-url"), "https://api.test/v2");
    assert.match(window.localStorage.getItem("docskit-api-base-urls"), /https:\/\/api\.test\/v2/);
    input.value = "https://evil.test";
    pressEnter();
    assert.equal(baseUrlState.value, "https://api.test/v2");
    assert.match(toolbar.querySelector(".api-base-url__error").textContent, /未在 OpenAPI 合同或代理白名单中声明/);
    input.value = "";
    pressEnter();
    assert.equal(baseUrlState.value, "");
    assert.equal(window.localStorage.getItem("docskit-api-base-url"), null);
  } finally {
    tools.unmount();
    window.close();
  }
});
