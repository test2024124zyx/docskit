"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const operations = require("../client-api-operations");
const headers = require("../client-api-headers");
const codeBlock = require("../code-block-core");

function createHarness() {
  const dom = new JSDOM(`<main><section class="api-reference" id="api">
    <div class="api-toolbar-host"></div>
    <div class="api-swagger-host">
      <div class="opblock-tag-section">
        <h3 class="opblock-tag">文档</h3>
        <div class="opblock"><div class="opblock-summary"><span class="opblock-summary-method">GET</span><span class="opblock-summary-path" data-path="/users"></span></div><div class="opblock-body">GET 内容</div></div>
        <div class="opblock"><div class="opblock-summary"><span class="opblock-summary-method">POST</span><span class="opblock-summary-path" data-path="/users"></span></div><div class="opblock-body">POST 内容</div></div>
      </div>
      <div class="request-url"><h4>Request URL</h4><pre class="microlight">https://docs.test/users</pre></div>
      <button class="btn try-out__btn">Try it out</button>
      <table class="live-responses-table"><tbody><tr><td>
        <h5>Response headers</h5><pre class="microlight"><span class="headerline"> content-type: application/json </span><span class="headerline"> x-request-id: 123 </span></pre>
      </td></tr></tbody></table>
    </div>
  </section></main>`, { url: "https://docs.test/", pretendToBeVisual: true });
  // 浏览器中由 code-block-core.js 提供，测试显式注入同一实现。
  dom.window.DocsKitCodeBlockCore = codeBlock;
  return {
    window: dom.window,
    container: dom.window.document.querySelector(".api-swagger-host"),
    toolbarHost: dom.window.document.querySelector(".api-toolbar-host"),
    dom
  };
}

function createTools(window, container, toolbarHost, overrides = {}) {
  return operations.create({
    window,
    container,
    toolbarHost,
    documentPath: "api.md",
    baseUrlState: { value: "" },
    defaultBaseUrl: "https://docs.test",
    allowedOrigins: new Set(["https://docs.test", "https://api.test"]),
    ...overrides
  });
}

test("工具栏渲染自定义请求头编辑器并写入当前会话", () => {
  const { window, container, toolbarHost } = createHarness();
  const headerState = headers.createState({ window, documentPath: "api.md" });
  const tools = createTools(window, container, toolbarHost, { headerState });
  try {
    tools.start();
    const editor = toolbarHost.querySelector(".api-headers");
    assert.ok(editor);
    editor.querySelector(".api-headers__toggle").click();
    editor.querySelector(".api-headers__add").click();
    const name = editor.querySelector(".api-header-row__name");
    name.value = "X-Tenant-Id";
    name.dispatchEvent(new window.Event("input", { bubbles: true }));
    const saved = JSON.parse(window.sessionStorage.getItem("docskit-api-headers:api.md"));
    assert.equal(saved[0].name, "X-Tenant-Id");
  } finally { tools.unmount(); }
});

test("接口切换器只展示当前接口，并在请求地址旁注入操作图标", () => {
  const { window, container, toolbarHost } = createHarness();
  const tools = createTools(window, container, toolbarHost);
  try {
    tools.start();
    const trigger = toolbarHost.querySelector(".api-select-trigger");
    const menu = toolbarHost.querySelector(".api-operation-field .api-menu");
    assert.equal(menu.hidden, true);
    trigger.click();
    assert.equal(menu.hidden, false);
    const items = menu.querySelectorAll(".api-menu__item");
    assert.equal(items.length, 2);
    assert.equal(items[0].classList.contains("is-selected"), true);
    const blocks = Array.from(container.querySelectorAll(".opblock"));
    assert.deepEqual(blocks.map((block) => block.hidden), [false, true]);
    items[1].click();
    assert.equal(menu.hidden, true);
    assert.deepEqual(blocks.map((block) => block.hidden), [true, false]);
    assert.match(trigger.textContent, /POST \/users/);
    const requestPre = container.querySelector(".request-url pre.microlight");
    assert.ok(requestPre.classList.contains("markdown-code__scroll"), "请求地址应使用统一代码块样式");
    const requestHeader = requestPre.previousElementSibling;
    assert.ok(requestHeader.classList.contains("api-code-header"));
    assert.equal(requestHeader.querySelector(".copy-button").dataset.copy, "https://docs.test/users");
    assert.equal(container.querySelector(".request-url h4").hidden, true);
    assert.equal(container.querySelectorAll(".api-history-summary-action").length, 2, "每个接口标题行应有历史入口");
    const tryOut = container.querySelector(".try-out__btn");
    assert.ok(tryOut.classList.contains("api-try-out-button"), "Try it out 应使用图标样式");
    assert.equal(tryOut.textContent.trim(), "Try it out");
    const headers = container.querySelector(".live-responses-table");
    const headersPre = headers.querySelector("pre.microlight");
    assert.ok(headersPre.classList.contains("markdown-code__scroll"), "响应头应使用统一代码块样式");
    const headersCopy = headersPre.previousElementSibling.querySelector(".copy-button");
    assert.equal(headersCopy.dataset.copy, "content-type: application/json\nx-request-id: 123");
    assert.equal(headers.querySelector("h5").hidden, true);
  } finally {
    tools.unmount();
    window.close();
  }
});

test("Base URL 输入框保存历史并拒绝白名单外地址", () => {
  const { window, container, toolbarHost } = createHarness();
  const baseUrlState = { value: "" };
  const tools = createTools(window, container, toolbarHost, { baseUrlState });
  try {
    tools.start();
    const input = toolbarHost.querySelector(".api-base-url__input");
    assert.equal(input.value, "https://docs.test");
    const pressEnter = () => input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    input.value = "https://api.test/v2/";
    pressEnter();
    assert.equal(baseUrlState.value, "https://api.test/v2");
    assert.equal(window.localStorage.getItem("docskit-api-base-url"), "https://api.test/v2");
    assert.match(window.localStorage.getItem("docskit-api-base-urls"), /https:\/\/api\.test\/v2/);
    const historyTrigger = toolbarHost.querySelector(".api-base-url__history-trigger");
    historyTrigger.click();
    const historyMenu = toolbarHost.querySelector(".api-base-url .api-menu");
    assert.equal(historyMenu.hidden, false);
    assert.match(historyMenu.textContent, /https:\/\/api\.test\/v2/);
    historyMenu.querySelector(".api-menu__item").click();
    assert.equal(historyMenu.hidden, true);
    input.value = "https://evil.test";
    pressEnter();
    assert.equal(baseUrlState.value, "https://api.test/v2");
    assert.match(toolbarHost.querySelector(".api-base-url__error").textContent, /未在 OpenAPI 合同或代理白名单中声明/);
    input.value = "";
    pressEnter();
    assert.equal(baseUrlState.value, "");
    assert.equal(window.localStorage.getItem("docskit-api-base-url"), null);
  } finally {
    tools.unmount();
    window.close();
  }
});

test("每次请求写入历史，截断超长正文并过滤凭据请求头且不持久化敏感响应体", async () => {
  const { window } = createHarness();
  try {
    // 非敏感公开请求：按 UTF-8 字节上限截断正文并正常写入历史。
    const body = "x".repeat(operations.MAX_BODY_BYTES + 10);
    const publicResponse = new Response(body, { status: 200, statusText: "OK", headers: { "Content-Type": "text/plain" } });
    await operations.recordResponse(window, {
      documentPath: "api.md",
      method: "get",
      url: "https://api.test/public?x=1",
      status: publicResponse.status,
      statusText: publicResponse.statusText,
      headers: publicResponse.headers,
      requestHeaders: [["X-Request-Id", "request-0"]],
      response: publicResponse,
      durationMs: 5
    });
    const publicHistory = operations.readHistory(window);
    assert.equal(publicHistory.length, 1);
    assert.equal(publicHistory[0].path, "/public?x=1");
    assert.equal(publicHistory[0].body.length, operations.MAX_BODY_BYTES);
    assert.equal(publicHistory[0].truncated, true);

    // 携带认证头或返回 Set-Cookie 的敏感请求：剥离凭据头且默认不持久化敏感响应体。
    const authResponse = new Response('{"secretProfile":"confidential"}', { status: 201, statusText: "Created", headers: { "Content-Type": "application/json", "Set-Cookie": "session=1" } });
    await operations.recordResponse(window, {
      documentPath: "api.md",
      method: "post",
      url: "https://api.test/users?x=1",
      status: authResponse.status,
      statusText: authResponse.statusText,
      headers: authResponse.headers,
      requestHeaders: [
        ["Authorization", "Bearer secret"],
        ["X-Api-Token", "token-value"],
        ["X-Request-Id", "request-1"],
        ["Content-Type", "application/json"]
      ],
      response: authResponse,
      durationMs: 9
    });
    const history = operations.readHistory(window);
    assert.equal(history.length, 2);
    assert.equal(history[0].path, "/users?x=1");
    assert.equal(history[0].body, "");
    assert.equal(history[0].bodyRedacted, true);
    assert.equal(history[0].truncated, false);
    assert.deepEqual(history[0].headers.map(([name]) => name.toLowerCase()), ["content-type"]);
    assert.deepEqual(history[0].requestHeaders, [["X-Request-Id", "request-1"], ["Content-Type", "application/json"]]);

    await operations.recordResponse(window, {
      documentPath: "api.md",
      method: "GET",
      url: "https://api.test/orders",
      status: 200,
      statusText: "OK",
      headers: new Headers({ "Content-Type": "application/json" }),
      response: new Response('{"ok":true}', { status: 200, headers: { "Content-Type": "application/json" } }),
      durationMs: 3
    });
    assert.equal(operations.readHistory(window)[0].path, "/orders");
    assert.equal(operations.readHistory(window)[0].body, '{"ok":true}');
  } finally {
    window.close();
  }
});

test("历史抽屉支持 URL 模糊搜索、清空与关闭", () => {
  const { window, container, toolbarHost } = createHarness();
  const tools = createTools(window, container, toolbarHost);
  try {
    operations.addHistory(window, { method: "GET", url: "https://api.test/users?q=1", path: "/users?q=1", status: 200, savedAt: Date.now(), requestHeaders: [], headers: [], body: "{}" });
    operations.addHistory(window, { method: "POST", url: "https://api.test/orders", path: "/orders", status: 201, savedAt: Date.now(), requestHeaders: [], headers: [], body: "" });
    tools.start();
    const historyTrigger = container.querySelector(".api-history-summary-action");
    assert.ok(historyTrigger, "接口标题行应有历史入口");
    historyTrigger.click();
    const drawer = window.document.querySelector(".api-history-drawer");
    assert.equal(drawer.hidden, false);
    assert.equal(drawer.querySelectorAll(".api-history-item").length, 2);
    assert.ok(drawer.querySelector(".markdown-code__line"), "历史响应体也应包装为可滚动代码行");
    assert.equal(drawer.querySelectorAll(".api-history-item")[0].querySelectorAll(".code-block").length, 3, "历史详情应统一为请求头、响应头、响应体三个代码块");
    const search = drawer.querySelector(".api-history-drawer__search");
    search.value = "orders";
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(drawer.querySelectorAll(".api-history-item").length, 1);
    assert.match(drawer.textContent, /\/orders/);
    search.value = "missing";
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.match(drawer.textContent, /没有匹配的请求地址/);
    drawer.querySelector(".api-history-drawer__clear").click();
    assert.equal(drawer.querySelectorAll(".api-history-item").length, 0);
    assert.match(drawer.textContent, /还没有调试历史/);
    drawer.querySelector(".api-history-drawer__close").click();
    assert.equal(drawer.hidden, true);
  } finally {
    tools.unmount();
    window.close();
  }
});

test("localStorage 不可用时历史读写自动降级", () => {
  const { window } = createHarness();
  try {
    Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new Error("denied"); } });
    assert.deepEqual(operations.readHistory(window), []);
    assert.doesNotThrow(() => operations.addHistory(window, { method: "GET", url: "https://api.test/", path: "/", status: 200 }));
    assert.doesNotThrow(() => operations.clearHistory(window));
    assert.deepEqual(operations.readHistory(window), []);
  } finally {
    window.close();
  }
});

test("接口切换使用实时 DOM，Swagger 重建节点后仍能正确隐藏", () => {
  const { window, container, toolbarHost } = createHarness();
  const tools = createTools(window, container, toolbarHost);
  try {
    tools.start();
    const trigger = toolbarHost.querySelector(".api-select-trigger");
    const menu = toolbarHost.querySelector(".api-operation-field .api-menu");
    trigger.click();
    const items = menu.querySelectorAll(".api-menu__item");
    const postBlock = Array.from(container.querySelectorAll(".opblock"))[1];
    assert.equal(postBlock.hidden, true);
    // 模拟 Swagger 执行后重建的接口节点，默认可见。
    const rebuilt = postBlock.cloneNode(true);
    rebuilt.hidden = false;
    postBlock.replaceWith(rebuilt);
    items[1].click();
    assert.equal(rebuilt.hidden, false);
    assert.equal(Array.from(container.querySelectorAll(".opblock"))[0].hidden, true);
    trigger.click();
    menu.querySelectorAll(".api-menu__item")[0].click();
    assert.equal(rebuilt.hidden, true);
    assert.equal(Array.from(container.querySelectorAll(".opblock"))[0].hidden, false);
  } finally {
    tools.unmount();
    window.close();
  }
});

test("创建时清理旧结果键，历史记录按 30 天过期", () => {
  const { window, container, toolbarHost } = createHarness();
  window.localStorage.setItem("docskit-api-result:api.md:GET:/users", "{}");
  const expired = Date.now() - 31 * 24 * 60 * 60 * 1000;
  window.localStorage.setItem("docskit-api-history", JSON.stringify([
    { method: "GET", url: "https://api.test/old", path: "/old", status: 200, savedAt: expired },
    { method: "GET", url: "https://api.test/new", path: "/new", status: 200, savedAt: Date.now() }
  ]));
  const tools = createTools(window, container, toolbarHost);
  try {
    tools.start();
    assert.equal(window.localStorage.getItem("docskit-api-result:api.md:GET:/users"), null);
    const history = operations.readHistory(window);
    assert.equal(history.length, 1);
    assert.equal(history[0].path, "/new");
    const stored = window.localStorage.getItem("docskit-api-history");
    assert.match(stored, /\/new/);
    assert.doesNotMatch(stored, /\/old/);
  } finally {
    tools.unmount();
    window.close();
  }
});

test("Swagger 响应体统一为顶部复制的代码块并移除浮动按钮", () => {
  const { window, container, toolbarHost } = createHarness();
  const table = window.document.createElement("table");
  table.className = "live-responses-table";
  const row = window.document.createElement("tr");
  const cell = window.document.createElement("td");
  const highlight = window.document.createElement("div");
  highlight.className = "highlight-code";
  highlight.innerHTML = '<div class="copy-to-clipboard"><button type="button"></button></div><button type="button" class="download-contents">Download</button><pre class="microlight">{"ok":true}</pre>';
  cell.append(highlight);
  row.append(cell);
  table.append(row);
  container.append(table);
  const tools = createTools(window, container, toolbarHost);
  try {
    tools.start();
    assert.ok(highlight.classList.contains("code-block"));
    assert.ok(highlight.classList.contains("markdown-code"));
    const header = highlight.querySelector(".api-code-header");
    assert.ok(header, "响应体应使用顶部标题栏");
    assert.match(header.textContent, /Response body/);
    const copy = header.querySelector(".copy-button");
    assert.ok(copy, "响应体应使用顶部复制按钮");
    assert.equal(copy.dataset.copy, '{"ok":true}');
    const pre = highlight.querySelector("pre.microlight");
    assert.ok(pre.classList.contains("markdown-code__scroll"), "响应体内容应在内部滚动");
    assert.equal(highlight.querySelector(".copy-to-clipboard").hidden, true);
    assert.equal(highlight.querySelector(".download-contents").hidden, true);
    assert.match(highlight.textContent, /\{"ok":true\}/);
  } finally {
    tools.unmount();
    window.close();
  }
});
