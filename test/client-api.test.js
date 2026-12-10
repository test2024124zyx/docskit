"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const api = require("../client-api");
const headers = require("../client-api-headers");
const renderer = require("../client-api-renderer");
const reference = { connectSources: ["https://api.docs.test"], spec: { openapi: "3.1.0", info: { title: "查询接口", version: "1" }, servers: [{ url: "https://api.docs.test" }], paths: {} } };

function fixture(t, cold = false) {
  const window = new JSDOM('<div id="api"></div>', { url: "https://docs.test/manual/" }).window;
  const container = window.document.querySelector("#api");
  const state = { mounted: 0, unmounted: 0, configuration: null };
  const factory = (configuration) => { state.configuration = configuration; return {}; };
  t.mock.method(renderer, "create", () => ({ plugin() { return {}; }, async mount() { state.mounted += 1; container.textContent = "接口已就绪"; }, unmount() { state.unmounted += 1; } }));
  if (!cold) {
    window.SwaggerUIBundle = factory;
    const style = window.document.createElement("link");
    style.dataset.docskitSwaggerStyle = "true";
    style.dataset.loaded = "true";
    window.document.head.append(style);
  }
  const load = () => {
    window.SwaggerUIBundle = factory;
    window.document.querySelector('script[data-docskit-swagger]')?.onload();
    window.document.querySelector('link[data-docskit-swagger-style]')?.onload();
  };
  t.after(() => { api.unmount(); window.close(); });
  return { window, container, state, factory, load };
}

test("内存合同保持原文，认证回调与静态部署基址一致", (t) => {
  const { window } = fixture(t);
  const config = api.createConfiguration(reference, { window, base: "/manual/" });
  assert.deepEqual(config.spec, reference.spec);
  assert.notEqual(config.spec, reference.spec);
  assert.equal(config.oauth2RedirectUrl, "https://docs.test/manual/vendor/oauth2-redirect.html");
  for (const key of ["persistAuthorization", "queryConfigEnabled", "deepLinking", "withCredentials"]) assert.equal(config[key], false);
  assert.equal(config.validatorUrl, null);
  assert.equal(config.defaultModelsExpandDepth, -1);
  assert.equal(config.docExpansion, "full");
});

test("主动请求保留认证头，拒绝隐式Cookie、重定向和非法来源", async (t) => {
  const { window } = fixture(t);
  const calls = [];
  window.fetch = async (input, init) => { calls.push({ input, init }); return { ok: true }; };
  const config = api.createConfiguration(reference, { window });
  assert.equal(calls.length, 0);
  await config.customFetch("https://api.docs.test/users", { method: "GET", credentials: "include", headers: { Authorization: "Bearer test-token" } });
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[0].init.headers.Authorization, "Bearer test-token");
  await config.customFetch("/api/search");
  for (const [url, error] of [["file:///private", /HTTP/], ["https://user:password@api.docs.test/users", /用户名/], ["https://api.docs.test.evil.test/", /未声明/]]) await assert.rejects(config.customFetch(url), error);
  assert.equal(calls.length, 2);
  await assert.rejects(api.createConfiguration({ spec: reference.spec }, { window }).customFetch("https://api.docs.test/"), /未声明/);
});

test("自定义请求头注入拦截器并覆盖同名头，保留头被过滤", (t) => {
  const { window } = fixture(t);
  const headerState = headers.createState({ window, documentPath: "api.md" });
  headerState.addEntry({ name: "X-Tenant-Id", value: "team-a" });
  headerState.addEntry({ name: "Authorization", value: "Bearer custom" });
  headerState.addEntry({ name: "Cookie", value: "session=1" });
  const config = api.createConfiguration(reference, { window, headerState });
  const request = config.requestInterceptor({ headers: { Authorization: "Bearer old", Accept: "application/json" } });
  assert.equal(request.headers.Authorization, "Bearer custom");
  assert.equal(request.headers["X-Tenant-Id"], "team-a");
  assert.equal(request.headers.Accept, "application/json");
  assert.equal(request.headers.Cookie, undefined);
});

test("离开页面正式卸载视图、取消请求，并拒绝迟到的发送动作", async (t) => {
  const { window, container, state } = fixture(t);
  window.fetch = (input, options) => new Promise((resolve, reject) => options.signal.addEventListener("abort", () => reject(new Error("底层已取消")), { once: true }));
  await api.mount(container, reference);
  const rejected = assert.rejects(state.configuration.customFetch("https://api.docs.test/users"), /取消/);
  api.unmount();
  await rejected;
  assert.equal(state.unmounted, 1);
  assert.equal(container.childElementCount, 0);
  await assert.rejects(state.configuration.customFetch("https://api.docs.test/users"), /页面已关闭/);
});

test("样式和脚本全部就绪才挂载，切换主题不重建表单", async (t) => {
  const { window, container, state, factory } = fixture(t, true);
  const pending = api.mount(container, reference, { base: "/manual/", theme: "light" });
  const script = window.document.querySelector('script[data-docskit-swagger]');
  assert.equal(script.getAttribute("src"), "/manual/vendor/swagger-ui-bundle.js");
  api.updateTheme("dark");
  window.SwaggerUIBundle = factory;
  script.onload();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.mounted, 0);
  window.document.querySelector('link[data-docskit-swagger-style]').onload();
  await pending;
  assert.equal(window.document.documentElement.classList.contains("dark-mode"), true);
  const input = window.document.createElement("input");
  input.value = "未发送的参数";
  container.append(input);
  api.updateTheme("light");
  assert.equal(window.document.documentElement.classList.contains("dark-mode"), false);
  assert.equal(input.value, "未发送的参数");
  assert.equal(state.mounted, 1);
});

test("脚本和样式失败都能重试，迟到加载不会重挂已经离开的文档", async (t) => {
  for (const resource of ["script[data-docskit-swagger]", "link[data-docskit-swagger-style]"]) {
    const { window, container, state, load } = fixture(t, true);
    const pending = api.mount(container, reference, { theme: "light" });
    window.document.querySelector(resource).onerror();
    await pending;
    assert.match(container.textContent, /重新加载/);
    api.updateTheme("dark");
    container.querySelector("button").click();
    load();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(state.mounted, 1);
    assert.equal(window.document.documentElement.classList.contains("dark-mode"), true);
    api.unmount();
    window.close();
  }
  const { container, state, load } = fixture(t, true);
  const late = api.mount(container, reference);
  api.unmount();
  load();
  await late;
  assert.equal(state.mounted, 0);
});

test("组件初始化失败可恢复，库加载超时给出明确信息", async (t) => {
  const { window, container, factory } = fixture(t);
  window.SwaggerUIBundle = () => { throw new Error("规范展示失败"); };
  await api.mount(container, reference);
  assert.match(container.textContent, /规范展示失败/);
  window.SwaggerUIBundle = factory;
  container.querySelector("button").click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(container.textContent, "接口已就绪");
  assert.equal(container.hasAttribute("aria-busy"), false);
  api.unmount();
  const cold = fixture(t, true);
  let timeout;
  cold.window.setTimeout = (callback) => { timeout = callback; return 1; };
  const pending = api.mount(cold.container, reference);
  timeout();
  await pending;
  assert.match(cold.container.textContent, /加载超时/);
});

test("网络错误、调用方取消及超时都提供可操作错误并释放控制器", async (t) => {
  const { window } = fixture(t);
  const controllers = new Set();
  const config = api.createConfiguration(reference, { window, controllers });
  window.fetch = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(config.customFetch("https://api.docs.test/users"), /跨域/);
  const aborted = new window.AbortController();
  aborted.abort();
  await assert.rejects(config.customFetch("https://api.docs.test/users", { signal: aborted.signal }), /取消/);
  window.fetch = (input, options) => new Promise((resolve, reject) => options.signal.addEventListener("abort", () => reject(new Error("底层取消")), { once: true }));
  const controller = new window.AbortController();
  const rejection = assert.rejects(config.customFetch("https://api.docs.test/", { signal: controller.signal }), /取消/);
  controller.abort();
  await rejection;
  let timeout;
  window.setTimeout = (callback) => { timeout = callback; return 1; };
  const timedOut = assert.rejects(config.customFetch("https://api.docs.test/"), /30 秒/);
  timeout();
  await timedOut;
  assert.equal(controllers.size, 0);
});

test("代理启用时跨域请求发给同源代理并按协议传递目标信息", async (t) => {
  const { window } = fixture(t);
  const calls = [];
  window.fetch = async (input, init) => {
    calls.push({ input: String(input), init });
    return { status: 201, statusText: "Created", headers: new globalThis.Headers({ "Content-Type": "text/plain" }), body: null, url: "https://docs.test/api/proxy", redirected: false, type: "basic" };
  };
  const config = api.createConfiguration(reference, { window, proxy: { enabled: true, allow: [] } });
  const response = await config.customFetch("https://api.docs.test/users?q=1", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: "secret=1" },
    body: '{"a":1}'
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, "https://docs.test/api/proxy");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.redirect, "manual");
  assert.equal(calls[0].init.headers["X-Docskit-Target-Url"], "https://api.docs.test/users?q=1");
  assert.equal(calls[0].init.headers["X-Docskit-Target-Method"], "POST");
  assert.equal(calls[0].init.body, '{"a":1}');
  const targetHeaders = Object.fromEntries(JSON.parse(Buffer.from(calls[0].init.headers["X-Docskit-Target-Headers"], "base64url").toString("utf8")));
  assert.deepEqual(targetHeaders, { "content-type": "application/json" });
  assert.equal(response.status, 201);
  assert.equal(response.url, "https://api.docs.test/users?q=1");
});

test("代理层错误转换为中文可操作错误", async (t) => {
  const { window } = fixture(t);
  window.fetch = async () => ({
    status: 403,
    statusText: "Forbidden",
    headers: new globalThis.Headers({ "X-Docskit-Proxy-Error": "1", "Content-Type": "application/json" }),
    body: null,
    json: async () => ({ error: "此 API 来源未在合同或代理白名单中声明" })
  });
  const config = api.createConfiguration(reference, { window, proxy: { enabled: true, allow: [] } });
  await assert.rejects(config.customFetch("https://api.docs.test/users"), /未在合同或代理白名单/);
});

test("同源请求和未启用代理时仍由浏览器直连", async (t) => {
  const { window } = fixture(t);
  const calls = [];
  window.fetch = async (input) => {
    calls.push(String(input));
    return { status: 200, statusText: "", headers: new globalThis.Headers(), body: null, url: "", redirected: false, type: "basic" };
  };
  const config = api.createConfiguration(reference, { window, proxy: { enabled: true, allow: [] } });
  await config.customFetch("https://docs.test/api/search", { method: "GET" });
  assert.equal(calls[0], "https://docs.test/api/search");
  const direct = api.createConfiguration(reference, { window, proxy: { enabled: false } });
  await direct.customFetch("https://api.docs.test/users");
  assert.equal(calls[1], "https://api.docs.test/users");
});

test("代理转发 FormData 时保留浏览器编码后的 boundary", async (t) => {
  const { window } = fixture(t);
  // JSDOM 与 Node 的实现不同，统一成同一套 Fetch 类才能验证真实编码路径。
  Object.defineProperty(window, "FormData", { configurable: true, value: globalThis.FormData });
  Object.defineProperty(window, "Request", { configurable: true, value: globalThis.Request });
  let captured;
  window.fetch = async (input, init) => {
    captured = init;
    return { status: 204, statusText: "", headers: new globalThis.Headers(), body: null, url: "", redirected: false, type: "basic" };
  };
  const config = api.createConfiguration(reference, { window, proxy: { enabled: true, allow: [] } });
  const form = new window.FormData();
  form.append("field", "值");
  await config.customFetch("https://api.docs.test/upload", { method: "POST", body: form });
  const targetHeaders = Object.fromEntries(JSON.parse(Buffer.from(captured.headers["X-Docskit-Target-Headers"], "base64url").toString("utf8")));
  assert.match(targetHeaders["content-type"], /^multipart\/form-data; boundary=/);
  assert.ok(captured.body instanceof ArrayBuffer || ArrayBuffer.isView(captured.body));
});

test("收到响应后把结果交给记录回调", async (t) => {
  const { window } = fixture(t);
  const recorded = [];
  window.fetch = async () => ({
    status: 200,
    statusText: "OK",
    headers: new globalThis.Headers({ "Content-Type": "application/json" }),
    body: null,
    url: "https://api.docs.test/users",
    redirected: false,
    type: "basic"
  });
  const config = api.createConfiguration(reference, {
    window,
    recordResponse: (payload) => recorded.push(payload),
    documentPath: "guide/api.md"
  });
  await config.customFetch("https://api.docs.test/users", { method: "GET", headers: { Authorization: "Bearer token" } });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].documentPath, "guide/api.md");
  assert.equal(recorded[0].method, "GET");
  assert.equal(recorded[0].status, 200);
  assert.deepEqual(recorded[0].requestHeaders, [["authorization", "Bearer token"]]);
});

test("结果记录失败不影响调试响应返回", async (t) => {
  const { window } = fixture(t);
  window.fetch = async () => ({
    status: 200,
    statusText: "OK",
    headers: new globalThis.Headers(),
    body: null,
    url: "https://api.docs.test/users",
    redirected: false,
    type: "basic"
  });
  const config = api.createConfiguration(reference, { window, recordResponse: () => Promise.reject(new Error("storage failed")) });
  const response = await config.customFetch("https://api.docs.test/users");
  assert.equal(response.status, 200);
  await new Promise((resolve) => setImmediate(resolve));
});

test("自定义 Base URL 改写请求地址并仍校验来源", async (t) => {
  const { window } = fixture(t);
  const calls = [];
  window.fetch = async (input) => {
    calls.push(String(input));
    return { status: 200, statusText: "", headers: new globalThis.Headers(), body: null, url: "", redirected: false, type: "basic" };
  };
  const baseUrlState = { value: "" };
  const spec = { openapi: "3.1.0", info: { title: "T", version: "1" }, servers: [{ url: "https://api.docs.test/v1" }], paths: {} };
  const config = api.createConfiguration({ spec, connectSources: ["https://api.docs.test", "https://staging.docs.test"] }, { window, baseUrlState });
  assert.equal(config.defaultBaseUrl, "https://api.docs.test/v1");
  baseUrlState.value = "https://staging.docs.test/v2";
  await config.customFetch("https://api.docs.test/v1/users?x=1");
  assert.equal(calls[0], "https://staging.docs.test/v2/users?x=1");
  baseUrlState.value = "https://evil.test";
  await assert.rejects(config.customFetch("https://api.docs.test/v1/users"), /未声明/);
});
