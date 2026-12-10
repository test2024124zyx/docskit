"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const api = require("../client-api");
const headers = require("../client-api-headers");
const { createSwaggerWindow, waitFor, button } = require("./helpers/swagger");

async function mountSnippets(t, snippetOptions = {}, prepareOptions = () => ({})) {
  const context = createSwaggerWindow(t);
  const { window, container } = context;
  const requests = [];
  window.fetch = async (input) => { requests.push(String(input)); return new Response("完成", { headers: { "Content-Type": "text/plain" } }); };
  const spec = { openapi: "3.1.0", info: { title: "代码示例", version: "1" }, servers: [{ url: "/" }], paths: { "/items": { get: { responses: { "200": { description: "成功" } } } } } };
  const config = api.createConfiguration({ spec }, { window, ...prepareOptions(window) });
  window.SwaggerUIBundle({ ...config, domNode: container, docExpansion: "full", syntaxHighlight: { activated: false }, requestSnippets: { ...config.requestSnippets, ...snippetOptions }, plugins: [...config.plugins] });
  await waitFor(() => container.querySelector(".try-out__btn"), "调试入口未加载");
  container.querySelector(".try-out__btn").click();
  await waitFor(() => button(container, "Execute"), "发送操作未启用");
  button(container, "Execute").click();
  await waitFor(() => container.textContent.includes("完成"), "请求未完成");
  return { ...context, requests };
}

test("真实请求代码使用原生页签，方向键与 Home/End 同步焦点、选择和代码面板", async (t) => {
  const { window, container, requests, errors } = await mountSnippets(t);
  const list = container.querySelector('[role="tablist"][aria-label="请求示例语言"]');
  assert.ok(list);
  const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
  assert.equal(tabs.length, 5);
  assert.ok(tabs.every((tab) => tab.tagName === "BUTTON" && tab.type === "button"));
  assert.equal(tabs.filter((tab) => tab.tabIndex === 0).length, 1);
  // JSDOM 不计算布局，用窄视口几何值验证真实页签事件只滚动语言条。
  const tabWidth = 100;
  const viewportWidth = 240;
  const viewportLeft = 20;
  const focusOptions = [];
  Object.defineProperties(list, { clientWidth: { value: viewportWidth }, clientLeft: { value: 0 } });
  list.getBoundingClientRect = () => ({ left: viewportLeft, right: viewportLeft + viewportWidth });
  list.scrollTop = 73;
  tabs.forEach((tab, index) => {
    tab.getBoundingClientRect = () => ({ left: viewportLeft + index * tabWidth - list.scrollLeft, right: viewportLeft + (index + 1) * tabWidth - list.scrollLeft });
    const originalFocus = tab.focus.bind(tab);
    tab.focus = (options) => { focusOptions.push(options); originalFocus(options); };
  });
  const panel = () => container.querySelector('[role="tabpanel"]');
  const press = async (tab, key, target) => {
    tab.focus();
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    tab.dispatchEvent(event);
    await waitFor(() => tabs[target].getAttribute("aria-selected") === "true", "键盘选择未更新");
    assert.equal(event.defaultPrevented, true);
    assert.equal(window.document.activeElement, tabs[target]);
    assert.equal(panel().getAttribute("aria-labelledby"), tabs[target].id);
    assert.equal(tabs[target].getAttribute("aria-controls"), panel().id);
    assert.deepEqual(focusOptions.at(-1), { preventScroll: true });
    assert.equal(list.scrollTop, 73);
    assert.ok(tabs[target].getBoundingClientRect().left >= viewportLeft);
    assert.ok(tabs[target].getBoundingClientRect().right <= viewportLeft + viewportWidth);
  };
  await press(tabs[0], "End", 4);
  assert.ok(panel().textContent.includes("import requests"));
  await press(tabs[4], "Home", 0);
  await press(tabs[0], "ArrowLeft", 4);
  await press(tabs[4], "ArrowRight", 0);
  const ignored = new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
  tabs[0].dispatchEvent(ignored);
  assert.equal(ignored.defaultPrevented, false);
  tabs[3].click();
  await waitFor(() => panel().textContent.includes("const response = await fetch"), "JavaScript 页签未显示代码");
  assert.equal(tabs[3].tabIndex, 0);
  assert.equal(tabs[0].tabIndex, -1);
  assert.equal(requests.length, 1);
  assert.deepEqual(errors, []);
});

test("请求示例默认展示语言页签并复用文档代码块结构与复制按钮", async (t) => {
  // 折叠配置不再影响代码展示，请求示例始终以多 tab 形式出现。
  const { container, requests, errors } = await mountSnippets(t, { defaultExpanded: false });
  assert.equal(button(container, "收起请求代码"), undefined);
  assert.equal(button(container, "展开请求代码"), undefined);
  assert.ok(container.querySelector('[role="tablist"][aria-label="请求示例语言"]'));
  const panel = container.querySelector('[role="tabpanel"]');
  const block = panel.querySelector(".markdown-code");
  assert.ok(block, "请求示例应使用文档代码块结构");
  assert.match(block.querySelector(".code-header").textContent, /cURL \(bash\)/);
  assert.ok(block.querySelectorAll(".markdown-code__line").length > 0);
  const copy = block.querySelector(".copy-button[data-copy]");
  assert.ok(copy, "请求示例应使用文档代码块的复制按钮");
  assert.match(copy.dataset.copy, /curl/);
  assert.match(panel.querySelector(".markdown-code__content").textContent, /curl/);

  button(container, "Python").click();
  await waitFor(() => panel.querySelector(".markdown-code__content")?.textContent.includes("import requests"), "Python 页签未生效");
  assert.match(panel.querySelector(".copy-button").dataset.copy, /import requests/);
  assert.match(panel.querySelector(".code-header").textContent, /Python/);
  assert.equal(requests.length, 1);
  assert.deepEqual(errors, []);
});

test("未提供可用代码语言时不生成失效页签", async (t) => {
  const { container, errors } = await mountSnippets(t, { languages: ["unavailable"] });
  assert.equal(container.querySelector('[role="tablist"][aria-label="请求示例语言"]'), null);
  assert.deepEqual(errors, []);
});

test("自定义请求头同步到请求示例并跟随编辑更新", async (t) => {
  let headerState = null;
  let entry = null;
  const { container } = await mountSnippets(t, {}, (window) => {
    headerState = headers.createState({ window, documentPath: "api.md" });
    entry = headerState.addEntry({ name: "X-Tenant-Id", value: "team-a" });
    return { headerState };
  });
  const snippets = () => container.querySelector(".request-snippets")?.textContent || "";
  await waitFor(() => snippets().includes("team-a"), "请求示例未包含自定义请求头");
  headerState.updateEntry(entry.id, { value: "team-b" });
  await waitFor(() => snippets().includes("team-b"), "请求示例未跟随请求头更新");
});

test("底部模型目录不再渲染，接口内部模型引用仍保留", async (t) => {
  const { window, container } = createSwaggerWindow(t);
  const spec = {
    openapi: "3.0.3",
    info: { title: "模型示例", version: "1" },
    paths: { "/items": { get: { responses: { "200": { description: "成功", content: { "application/json": { schema: { $ref: "#/components/schemas/Item" } } } } } } } },
    components: { schemas: { Item: { type: "object", properties: { id: { type: "string" } } } } }
  };
  const config = api.createConfiguration({ spec }, { window });
  window.SwaggerUIBundle({ ...config, domNode: container, docExpansion: "full", syntaxHighlight: { activated: false }, plugins: [...config.plugins] });
  await waitFor(() => container.querySelector(".opblock"), "接口未渲染");
  assert.equal(container.querySelector(".models"), null);
});
