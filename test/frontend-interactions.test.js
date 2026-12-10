const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");
const { JSDOM } = require("jsdom");

const root = path.resolve(__dirname, "..");
const delay = (time = 0) => new Promise((resolve) => setTimeout(resolve, time));
const documentData = (file = "guide/intro.md") => ({ path: file, title: file === "guide/intro.md" ? "入门" : "接口", updatedAt: "2026-01-01", headings: [{ id: "auth", level: 2, title: "认证" }], html: '<h2 id="auth">认证</h2><p>正文</p>' });

async function mount({ response, width = 1200, site = {}, health, api, mermaid } = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(root, "index.html"), "utf8"), { url: "http://docs.test/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  const requests = [];
  const observers = [];
  window.innerWidth = width;
  window.scrollTo = () => {};
  window.HTMLElement.prototype.scrollIntoView = function () { this.dataset.scrolled = "true"; };
  window.IntersectionObserver = class { constructor(callback) { observers.push(callback); } observe() {} disconnect() {} };
  window.requestAnimationFrame = (callback) => callback();
  if (api) window.DocsKitApi = api;
  if (mermaid) window.mermaid = mermaid;
  const tree = [{ type: "directory", path: "guide", title: "指南", children: [{ type: "file", path: "guide/intro.md", title: "入门" }, { type: "file", path: "guide/api.md", title: "接口" }] }];
  window.fetch = async (endpoint, options) => {
    requests.push(String(endpoint));
    if (response) {
      const custom = await response(endpoint, options);
      if (custom) return custom;
    }
    const url = new URL(endpoint, window.location.href);
    const payload = url.pathname === "/api/bootstrap" ? { config: { site, topbar: { version: "v1", links: [{ label: "官网", href: "https://example.com" }] }, sidebar: {} }, tree, documents: [], defaultPath: "guide/intro.md", health }
      : url.pathname === "/api/document" ? documentData(url.searchParams.get("path"))
        : { results: [{ path: "guide/api.md", title: "接口", snippet: "认证接口" }] };
    return { ok: true, status: 200, json: async () => payload };
  };
  for (const file of ["search-core.js", "code-block-core.js", "client-search.js", "client-navigation.js", "document-view.js", "client-annotation.js", "client-reading.js", "client-llm-tools.js", "script.js"]) {
    if (fs.existsSync(path.join(root, file))) vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), dom.getInternalVMContext(), { filename: pathToFileURL(path.join(root, file)).href });
  }
  for (let attempt = 0; attempt < 30 && !window.document.querySelector("#doc-page"); attempt += 1) await delay();
  return { window, document: window.document, requests, observers, cleanup: () => dom.window.close() };
}

test("新关键词输入后和请求失败时不能操作旧搜索结果", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const mounted = await mount({ response: (endpoint) => endpoint.includes("q=new") ? pending : null });
  try {
    const { window, document, requests } = mounted;
    document.querySelector('[data-action="open-search"]').click();
    const input = document.querySelector("#search-input");
    input.value = "old";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await delay(220);
    assert.ok(document.querySelector(".search-result"));
    input.value = "new";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    const before = requests.filter((url) => url.startsWith("/api/document")).length;
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await delay(220);
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.equal(document.querySelector(".search-result"), null);
    assert.equal(requests.filter((url) => url.startsWith("/api/document")).length, before);
    release({ ok: false, status: 503, json: async () => ({ error: "搜索暂不可用" }) });
    await delay();
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.equal(requests.filter((url) => url.startsWith("/api/document")).length, before);
    assert.match(document.querySelector("#search-results").textContent, /搜索暂不可用/);
  } finally { release?.({ ok: true, json: async () => ({ results: [] }) }); mounted.cleanup(); }
});

test("文档链接保留修饰键和新窗口语义，普通点击继续站内导航", async () => {
  const mounted = await mount();
  try {
    const { window, document, requests } = mounted;
    const anchor = document.querySelector('[data-doc-path="guide/api.md"]');
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) {
      const event = new window.MouseEvent("click", { bubbles: true, cancelable: true, ...options });
      anchor.dispatchEvent(event);
      assert.equal(event.defaultPrevented, false);
    }
    anchor.target = "_blank";
    const external = new window.MouseEvent("click", { bubbles: true, cancelable: true });
    anchor.dispatchEvent(external);
    assert.equal(external.defaultPrevented, false);
    anchor.removeAttribute("target");
    const before = requests.length;
    anchor.click();
    await delay();
    assert.equal(requests.length, before + 1);
    assert.equal(window.location.search, "?doc=guide%2Fapi.md");
  } finally { mounted.cleanup(); }
});

test("折叠目录不可聚焦，移动抽屉管理背景及焦点恢复", async () => {
  const mounted = await mount({ width: 600 });
  try {
    const { document, window } = mounted;
    const sidebar = document.querySelector("#sidebar");
    assert.equal(sidebar.hasAttribute("inert"), true);
    const trigger = document.querySelector('[data-action="toggle-sidebar"]');
    trigger.focus();
    trigger.click();
    assert.equal(sidebar.hasAttribute("inert"), false);
    assert.equal(document.querySelector("main").hasAttribute("inert"), true);
    const heading = sidebar.querySelector(".side-nav__heading");
    heading.click();
    const children = sidebar.querySelector(".side-nav__children");
    assert.equal(children.hasAttribute("inert"), true);
    assert.equal(children.getAttribute("aria-hidden"), "true");
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(document.activeElement, trigger);
    assert.equal(document.querySelector("main").hasAttribute("inert"), false);
    window.innerWidth = 1200;
    window.dispatchEvent(new window.Event("resize"));
    assert.equal(sidebar.hasAttribute("inert"), false);
  } finally { mounted.cleanup(); }
});

test("文档未找到与网络错误提供可恢复状态并能原地重试", async () => {
  let fail = true;
  const mounted = await mount({ response: (endpoint) => fail && endpoint.includes("path=guide%2Fapi.md") ? { ok: false, status: 404, json: async () => ({ error: "文档不存在" }) } : null });
  try {
    mounted.document.querySelector('[data-doc-path="guide/api.md"]').click();
    await delay();
    assert.match(mounted.document.querySelector("#doc-content").textContent, /找不到文档/);
    assert.doesNotMatch(mounted.document.querySelector("#doc-content").textContent, /还没有 Markdown/);
    fail = false;
    mounted.document.querySelector('[data-action="retry-document"]').click();
    await delay();
    assert.equal(mounted.document.querySelector("#doc-page").dataset.title, "接口");
  } finally { mounted.cleanup(); }
});

test("阅读入口复用导航标题并提供前后篇、章节链接和移动目录", async () => {
  const mounted = await mount({ width: 600 });
  try {
    const { document, window } = mounted;
    assert.equal(document.querySelector(".version-select"), null);
    document.querySelector('[data-action="open-reading-settings"]').click();
    const settingsPanel = document.querySelector(".reading-panel");
    assert.match(settingsPanel.textContent, /v1/);
    settingsPanel.querySelector(".reading-panel__close").click();
    assert.equal(document.querySelector('#breadcrumb [data-doc-path="guide/intro.md"]').textContent, "指南");
    assert.equal(document.querySelector('.doc-pagination [rel="next"]').dataset.docPath, "guide/api.md");
    assert.ok(document.querySelector(".mobile-toc .toc__link"));
    document.querySelector('[data-action="toggle-topbar-menu"]').click();
    assert.equal(document.querySelector("#mobile-topbar-links").hidden, false);
    assert.match(document.querySelector("#mobile-topbar-links").textContent, /官网/);
    let copied = "";
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async (value) => { copied = value; } } });
    document.querySelector('[data-action="copy-heading-link"]').click();
    await delay();
    assert.equal(copied, "http://docs.test/?doc=guide%2Fintro.md#auth");
  } finally { mounted.cleanup(); }
});

test("顶栏 LLM 工具菜单提供 llms 与 Skill 入口", async () => {
  const mounted = await mount();
  try {
    const { document, window } = mounted;
    const trigger = document.querySelector('[data-action="open-llm-tools"]');
    assert.ok(trigger);
    trigger.click();
    const links = Array.from(document.querySelectorAll('.llm-tools-panel [role="menuitem"]'));
    assert.equal(links.length, 4);
    assert.equal(links[0].getAttribute("href"), "/llms.txt");
    assert.equal(links[1].getAttribute("href"), "/llms-full.txt");
    assert.equal(links[2].getAttribute("href"), "/skills/install.md");
    assert.equal(links[3].getAttribute("href"), "/docskit-doc-writing.zip");
    assert.equal(links[3].hasAttribute("download"), true);
    document.body.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    assert.equal(document.querySelector(".llm-tools-panel").hidden, true);
  } finally { mounted.cleanup(); }
});

test("关闭移动目录后焦点进入目标章节，键盘继续从正文阅读", async () => {
  const mounted = await mount({ width: 600 });
  try {
    const { document } = mounted;
    const details = document.querySelector(".mobile-toc");
    details.open = true;
    const link = details.querySelector('[data-heading-id="auth"]');
    link.focus();
    link.click();
    const heading = document.getElementById("auth");
    assert.equal(details.open, false);
    assert.equal(document.activeElement, heading);
    assert.equal(heading.tabIndex, -1);
    assert.equal(heading.dataset.scrolled, "true");
    assert.equal(mounted.window.location.hash, "#auth");
  } finally { mounted.cleanup(); }
});

test("页尾目录目标未相交时滚动结束仍能解锁，用户滚动会中断旧的平滑请求", async () => {
  const mounted = await mount({ response: (endpoint) => endpoint.startsWith("/api/document") ? { ok: true, json: async () => ({ ...documentData(), headings: [{ id: "auth", level: 2, title: "认证" }, { id: "last", level: 2, title: "尾节" }], html: '<h2 id="auth">认证</h2><p>正文</p><h2 id="last">尾节</h2>' }) } : null });
  try {
    const { window, document, observers } = mounted;
    const first = document.querySelector('#toc-list [data-heading-id="auth"]');
    const last = document.querySelector('#toc-list [data-heading-id="last"]');
    const observe = (id) => observers.at(-1)([{ target: document.getElementById(id), isIntersecting: true, intersectionRatio: 1 }]);
    last.click();
    observe("auth");
    assert.equal(last.getAttribute("aria-current"), "location", "平滑滚动途经章节不应抢走目标高亮");
    window.dispatchEvent(new window.Event("scrollend"));
    observe("auth");
    assert.equal(first.getAttribute("aria-current"), "location", "页尾无法进入观察区域时仍应恢复高亮更新");
    last.click();
    window.dispatchEvent(new window.Event("scroll"));
    await delay(220);
    observe("auth");
    assert.equal(first.getAttribute("aria-current"), "location", "无 scrollend 的浏览器在滚动稳定后也应解锁");
    for (const event of [new window.WheelEvent("wheel"), new window.Event("touchmove"), new window.KeyboardEvent("keydown", { key: "PageUp", bubbles: true })]) {
      last.click();
      (event.type === "keydown" ? document : window).dispatchEvent(event);
      observe("auth");
      assert.equal(first.getAttribute("aria-current"), "location", `${event.type} 应解除自动滚动目标`);
    }
    const frames = [];
    window.requestAnimationFrame = (callback) => frames.push(callback);
    delete document.getElementById("auth").dataset.scrolled;
    delete document.getElementById("last").dataset.scrolled;
    first.click();
    last.click();
    frames.splice(0).forEach((callback) => callback());
    assert.equal(document.getElementById("auth").dataset.scrolled, undefined);
    assert.equal(document.getElementById("last").dataset.scrolled, "true");
    last.click();
    window.dispatchEvent(new window.WheelEvent("wheel"));
    delete document.getElementById("last").dataset.scrolled;
    frames.splice(0).forEach((callback) => callback());
    assert.equal(document.getElementById("last").dataset.scrolled, undefined, "手动滚动后不能执行排队的旧自动滚动");
  } finally { mounted.cleanup(); }
});

test("网站链接菜单与导航抽屉互斥，关闭和跨断点时恢复可见焦点", async () => {
  const mounted = await mount({ width: 600 });
  try {
    const { document, window } = mounted;
    const menu = document.querySelector("#mobile-topbar-links");
    const trigger = document.querySelector('[data-action="toggle-topbar-menu"]');
    const sidebarTrigger = document.querySelector('[data-action="toggle-sidebar"]');
    sidebarTrigger.click();
    trigger.click();
    assert.equal(document.querySelector("#sidebar").classList.contains("is-open"), false);
    assert.equal(document.querySelector("main").hasAttribute("inert"), false);
    assert.equal(document.activeElement, menu.querySelector("a"));
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(menu.hidden, true);
    assert.equal(document.activeElement, trigger);
    trigger.click();
    menu.querySelector("a").click();
    assert.equal(menu.hidden, true);
    assert.equal(document.activeElement, trigger);
    trigger.click();
    window.innerWidth = 1000;
    window.dispatchEvent(new window.Event("resize"));
    assert.equal(menu.hidden, false);
    assert.equal(document.activeElement, menu.querySelector("a"));
    window.innerWidth = 1200;
    window.dispatchEvent(new window.Event("resize"));
    assert.equal(menu.hidden, true);
    assert.equal(document.activeElement, document.querySelector(".topbar-link"));
    window.innerWidth = 600;
    trigger.click();
    sidebarTrigger.click();
    assert.equal(menu.hidden, true);
    assert.equal(document.querySelector("#sidebar").classList.contains("is-open"), true);
  } finally { mounted.cleanup(); }
});

test("阅读复制按钮展示进行中与成功失败反馈，重复点击不会并发复制", async () => {
  const mounted = await mount({ response: (endpoint) => endpoint.startsWith("/api/document") ? { ok: true, json: async () => ({ ...documentData(), markdown: "## 认证\n正文" }) } : null });
  let release;
  try {
    const { document, window } = mounted;
    let calls = 0;
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText: () => { calls += 1; return new Promise((resolve) => { release = resolve; }); } } });
    const markdown = document.querySelector('[data-action="copy-markdown"]');
    // 页面操作以图标固定在面包屑行右侧：可见文本为空，状态通过可访问名称和气泡提示表达。
    assert.equal(markdown.parentElement.id, "page-actions");
    assert.ok(markdown.closest(".page-toolbar")?.querySelector("#breadcrumb"));
    assert.equal(markdown.textContent.trim(), "");
    const initialIcon = markdown.innerHTML;
    markdown.click();
    markdown.click();
    assert.equal(calls, 1);
    assert.equal(markdown.getAttribute("aria-label"), "复制 Markdown：正在复制…");
    assert.equal(markdown.getAttribute("aria-busy"), "true");
    release();
    await delay();
    assert.equal(markdown.getAttribute("aria-label"), "复制 Markdown：已复制");
    assert.equal(markdown.dataset.copyState, "success");
    assert.equal(markdown.hasAttribute("aria-busy"), false);
    assert.match(document.querySelector(".toast-region").textContent, /Markdown 已复制/);
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: undefined });
    const headingCopy = document.querySelector('[data-action="copy-heading-link"]');
    headingCopy.click();
    await delay();
    assert.equal(headingCopy.dataset.copyState, "error");
    assert.match(headingCopy.getAttribute("aria-label"), /复制失败/);
    assert.match(document.querySelector(".toast-region").textContent, /复制失败，请复制地址栏链接/);
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async () => {} } });
    headingCopy.click();
    await delay();
    assert.equal(headingCopy.dataset.copyState, "success");
    assert.match(headingCopy.getAttribute("aria-label"), /已复制/);
    await delay(1850);
    assert.equal(markdown.getAttribute("aria-label"), "复制 Markdown");
    assert.equal(markdown.innerHTML, initialIcon);
    assert.equal(headingCopy.getAttribute("aria-label"), "复制“认证”章节链接");
    assert.equal(headingCopy.hasAttribute("data-copy-state"), false);
  } finally { release?.(); mounted.cleanup(); }
});

test("页面操作图标位于面包屑行，跟随文档切换重建并保留打印导出", async () => {
  const mounted = await mount({ response: (endpoint) => {
    if (!endpoint.startsWith("/api/document")) return null;
    const target = new URL(endpoint, "http://docs.test").searchParams.get("path");
    if (target === "guide/api.md") return { ok: true, json: async () => ({ ...documentData("guide/api.md") }) };
    return { ok: true, json: async () => ({ ...documentData(), markdown: "## 认证\n正文", markdownUrl: "/raw/guide/intro.md", apiReference: { path: "openapi.yaml" } }) };
  } });
  try {
    const { document } = mounted;
    const actions = document.getElementById("page-actions");
    assert.equal(actions.hidden, false);
    assert.ok(actions.closest(".page-toolbar")?.querySelector("#breadcrumb"));
    const copy = actions.querySelector('[data-action="copy-markdown"]');
    assert.equal(copy.getAttribute("aria-label"), "复制 Markdown");
    assert.equal(copy.textContent.trim(), "");
    assert.ok(copy.querySelector("svg"));
    const download = actions.querySelector("a[download]");
    assert.equal(download.getAttribute("aria-label"), "下载 Markdown");
    assert.equal(download.textContent.trim(), "");
    const api = actions.querySelector('a[href="#docskit-api-reference"]');
    assert.equal(api.getAttribute("aria-label"), "查看 API 与在线调试");
    assert.equal(api.textContent.trim(), "");
    document.querySelector('[data-doc-path="guide/api.md"]').click();
    // 加载新文档时先清空上一页操作，防止复制到过期内容。
    assert.equal(actions.children.length, 0);
    assert.equal(actions.hidden, true);
    await delay();
    // 新文档没有 Markdown 原文与下载地址，但仍保留打印、导出和批注入口。
    assert.equal(actions.children.length, 3);
    assert.equal(actions.hidden, false);
    assert.ok(actions.querySelector('[data-action="print-document"]'));
    assert.ok(actions.querySelector('[data-action="export-html"]'));
    assert.ok(actions.querySelector('[data-action="open-annotations"]'));
    assert.equal(actions.querySelector('[data-action="copy-markdown"]'), null);
  } finally { mounted.cleanup(); }
});

test("切换文档保留首屏下方的移动目录与标题链接，迟到复制不污染新页面", async () => {
  const { renderMarkdown } = require("../markdown");
  const mounted = await mount({ width: 600, response: (endpoint) => {
    if (!endpoint.startsWith("/api/document")) return null;
    const base = documentData(new URL(endpoint, "http://docs.test").searchParams.get("path"));
    return { ok: true, json: async () => ({ ...base, ...renderMarkdown(`# ${base.title}\n\n## 认证\n\n正文`, base.path) }) };
  } });
  let release;
  try {
    const { document, window } = mounted;
    const toc = document.querySelector(".mobile-toc");
    const assertHeader = () => {
      assert.equal(document.querySelector(".doc-header").nextElementSibling, toc);
      assert.equal(toc.nextElementSibling.classList.contains("markdown-body"), true);
      assert.ok(document.querySelector('.doc-header h1 [data-action="copy-heading-link"]'));
      assert.equal(toc.querySelectorAll(".toc__link").length, 1);
    };
    assertHeader();
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText: () => new Promise((resolve) => { release = resolve; }) } });
    const oldCopy = document.querySelector('.doc-header h1 [data-action="copy-heading-link"]');
    oldCopy.click();
    document.querySelector('[data-doc-path="guide/api.md"]').click();
    await delay();
    assertHeader();
    assert.equal(oldCopy.isConnected, false);
    release();
    await delay();
    assert.equal(document.querySelector(".toast-region").textContent, "");
    assert.equal(document.querySelector('[data-action="copy-heading-link"]').hasAttribute("data-copy-state"), false);
  } finally { release?.(); mounted.cleanup(); }
});

test("键盘搜索选项关联输入框并保持可见，输入法确认不会打开文档", async () => {
  const mounted = await mount();
  try {
    const { document, window, requests } = mounted;
    document.querySelector('[data-action="open-search"]').click();
    const input = document.querySelector("#search-input");
    input.value = "认证";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await delay(220);
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert.equal(input.getAttribute("role"), "combobox");
    const selected = document.getElementById(input.getAttribute("aria-activedescendant"));
    assert.equal(selected.getAttribute("aria-selected"), "true");
    assert.equal(selected.dataset.scrolled, "true");
    const before = requests.length;
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    assert.equal(requests.length, before);
  } finally { mounted.cleanup(); }
});

test("文档支持打印和导出独立 HTML", async () => {
  const mounted = await mount();
  try {
    const { document, window } = mounted;
    let printed = 0;
    window.print = () => { printed += 1; };
    document.querySelector('[data-action="print-document"]').click();
    assert.equal(printed, 1);
    // 本机批注高亮不应混入导出的离线 HTML，原文文本保持不变。
    window.DocsKitAnnotation.addAnnotation({ path: "guide/intro.md", quote: "正文", prefix: "", suffix: "", start: 2, end: 4, note: "导出批注" });
    assert.ok(document.querySelector(".annotation-highlight"));
    let exported = null;
    let exportedBlob = null;
    window.URL.createObjectURL = (blob) => { exportedBlob = blob; return "blob:docskit-export"; };
    window.URL.revokeObjectURL = () => {};
    window.HTMLAnchorElement.prototype.click = function () { exported = { href: this.href, download: this.download }; };
    document.querySelector('[data-action="export-html"]').click();
    assert.equal(exported.download, "intro.html");
    assert.equal(exported.href, "blob:docskit-export");
    const exportedHtml = await exportedBlob.text();
    assert.equal(exportedHtml.includes("annotation-highlight"), false);
    assert.match(exportedHtml, /正文/);
    assert.ok(document.querySelector(".annotation-highlight"));
  } finally { mounted.cleanup(); }
});

test("搜索支持加载更多并保留已加载结果", async () => {
  const makeResult = (index) => ({ path: `guide/doc-${index}.md`, title: `文档 ${index}`, description: "", snippet: "片段", hash: "", sectionTitle: "", icon: "file-text" });
  const mounted = await mount({ response: (endpoint) => {
    if (!endpoint.startsWith("/api/search")) return null;
    const url = new URL(endpoint, "http://docs.test");
    const offset = Number(url.searchParams.get("offset") || 0);
    const results = offset === 0
      ? Array.from({ length: 31 }, (_, index) => makeResult(index))
      : Array.from({ length: 2 }, (_, index) => makeResult(31 + index));
    return { ok: true, json: async () => ({ results, total: 33 }) };
  } });
  try {
    const { document, window } = mounted;
    document.querySelector('[data-action="open-search"]').click();
    const input = document.querySelector("#search-input");
    input.value = "文档";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await delay(260);
    assert.equal(document.querySelectorAll(".search-result").length, 30);
    const more = document.querySelector(".search-more");
    assert.ok(more);
    assert.equal(more.hidden, false);
    more.click();
    await delay(80);
    assert.equal(document.querySelectorAll(".search-result").length, 32);
    assert.equal(document.querySelector(".search-more").hidden, true);
  } finally { mounted.cleanup(); }
});

test("搜索提供目录筛选并记录最近搜索", async () => {
  const result = { path: "guide/api.md", title: "接口", description: "", snippet: "认证", hash: "", sectionTitle: "", icon: "file-text" };
  const mounted = await mount({ searchResults: [result] });
  try {
    const { document, window, requests } = mounted;
    document.querySelector('[data-action="open-search"]').click();
    const filters = document.querySelectorAll(".search-filter");
    assert.ok(filters.length >= 2);
    const input = document.querySelector("#search-input");
    input.value = "认证";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await delay(240);
    assert.match(window.localStorage.getItem("docskit-search-recent") || "", /认证/);
    document.querySelector(".search-filter:not(.is-active)").click();
    await delay(80);
    assert.ok(requests.some((url) => url.includes("dir=guide")), "目录筛选应传给搜索接口");
  } finally { mounted.cleanup(); }
});

test("代码组同步语言并支持方向键，复制Markdown保留原始正文", async () => {
  const group = (suffix) => `<div class="markdown-code-group" data-code-group="sdk"><div role="tablist"><button role="tab" data-code-tab data-code-language="js" id="tab-js-${suffix}" aria-controls="panel-js-${suffix}" aria-selected="true">JavaScript</button><button role="tab" data-code-tab data-code-language="go" id="tab-go-${suffix}" aria-controls="panel-go-${suffix}" aria-selected="false" tabindex="-1">Go</button></div><div role="tabpanel" data-code-panel id="panel-js-${suffix}">js示例</div><div role="tabpanel" data-code-panel id="panel-go-${suffix}" hidden>go示例</div></div>`;
  const original = "## 接口\n\n```go\nfmt.Println(1)\n```";
  const mounted = await mount({ response: (endpoint) => endpoint.startsWith("/api/document") ? { ok: true, json: async () => ({ ...documentData(), markdown: original, markdownUrl: "/raw/guide/intro.md", html: group("a") + group("b") }) } : null });
  try {
    const { document, window } = mounted;
    document.querySelector("#tab-go-a").click();
    assert.equal(document.querySelector("#panel-go-a").hidden, false);
    assert.equal(document.querySelector("#panel-go-b").hidden, false);
    assert.equal(document.querySelector("#panel-js-b").hidden, true);
    document.querySelector("#tab-go-a").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    assert.equal(document.activeElement.id, "tab-js-a");
    assert.equal(document.querySelector("#tab-js-b").getAttribute("aria-selected"), "true");
    let copied;
    Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async (value) => { copied = value; } } });
    document.querySelector('[data-action="copy-markdown"]').click();
    await delay();
    assert.equal(copied, original);
    assert.equal(document.querySelector('#page-actions a[download]').getAttribute("href"), "/raw/guide/intro.md");
    assert.equal(document.querySelector('#page-actions a[download]').getAttribute("aria-label"), "下载 Markdown");
  } finally { mounted.cleanup(); }
});

test("同语言代码示例可独立切换，语言同步保留其他组已选的示例", async () => {
  const { renderMarkdown } = require("../markdown");
  const source = ["::: code-group sdk", "```javascript [fetch]", "fetch('/api')", "```", "```javascript [axios]", "axios.get('/api')", "```", "```go [Go]", "client.Get()", "```", ":::"].join("\n");
  const html = renderMarkdown(`${source}\n\n${source}`).html;
  const mounted = await mount({ response: (endpoint) => endpoint.startsWith("/api/document") ? { ok: true, json: async () => ({ ...documentData(), html }) } : null });
  try {
    const { document, window } = mounted;
    const groups = Array.from(document.querySelectorAll(".markdown-code-group"));
    const tabs = groups.map((group) => Array.from(group.querySelectorAll("[data-code-tab]")));
    const expectSelected = (groupIndex, tabIndex) => {
      tabs[groupIndex].forEach((tab, index) => {
        const selected = index === tabIndex;
        assert.equal(tab.getAttribute("aria-selected"), String(selected));
        assert.equal(tab.tabIndex, selected ? 0 : -1);
        assert.equal(document.getElementById(tab.getAttribute("aria-controls")).hidden, !selected);
      });
    };
    tabs[1][1].click();
    expectSelected(0, 0);
    expectSelected(1, 1);
    tabs[0][1].click();
    expectSelected(0, 1);
    expectSelected(1, 1);
    tabs[0][0].click();
    expectSelected(0, 0);
    expectSelected(1, 1);
    tabs[0][0].dispatchEvent(new window.KeyboardEvent("keydown", { key: "End", bubbles: true }));
    assert.equal(document.activeElement, tabs[0][2]);
    expectSelected(0, 2);
    expectSelected(1, 2);
    tabs[0][2].dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    assert.equal(document.activeElement, tabs[0][1]);
    expectSelected(0, 1);
    expectSelected(1, 0);
    assert.equal(window.localStorage.getItem("docs-code-language:sdk"), "javascript");
  } finally { mounted.cleanup(); }
});

test("章节搜索去除重复标题，保留不同章节、锚点和安全高亮", async () => {
  const mounted = await mount({ response: (endpoint) => endpoint.startsWith("/api/search") ? { ok: true, json: async () => ({ results: [
    { path: "guide/api.md", title: "接口", sectionTitle: "认证", hash: "#auth", snippet: '<img src=x onerror="alert(1)">认证' },
    { path: "guide/openapi.md", title: "OpenAPI 与在线调试", sectionTitle: "OpenAPI 与在线调试", hash: "#openapi", snippet: "在线认证示例" }
  ] }) } : null });
  try {
    const { document, window } = mounted;
    document.querySelector('[data-action="open-search"]').click();
    const input = document.querySelector("#search-input");
    input.value = "认证";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await delay(220);
    assert.equal(document.querySelector(".search-result").hash, "#auth");
    const titles = Array.from(document.querySelectorAll(".search-result strong"), (title) => title.textContent);
    assert.deepEqual(titles, ["接口 · 认证", "OpenAPI 与在线调试"]);
    assert.equal(document.querySelector(".search-result mark").textContent, "认证");
    assert.equal(document.querySelector(".search-result img"), null);
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await delay();
    assert.equal(window.location.hash, "#auth");
  } finally { mounted.cleanup(); }
});

test("可信站点地址生成逐文档canonical并显示内容更新延迟提示", async () => {
  const mounted = await mount({ site: { url: "https://docs.example.com/manual", seo: { canonical: "https://old.example.com/" } }, health: { index: { status: "degraded" }, configuration: { status: "ready" } } });
  try {
    assert.equal(mounted.document.querySelector('link[rel="canonical"]').href, "https://docs.example.com/manual/?doc=guide%2Fintro.md");
    assert.equal(mounted.document.querySelector('meta[property="og:url"]').content, "https://docs.example.com/manual/?doc=guide%2Fintro.md");
    assert.equal(mounted.document.querySelector("#site-status").hidden, false);
    assert.match(mounted.document.querySelector("#site-status").textContent, /最近可用内容/);
    mounted.document.querySelector('[data-doc-path="guide/api.md"]').click();
    await delay();
    assert.equal(mounted.document.querySelector('link[rel="canonical"]').href, "https://docs.example.com/manual/?doc=guide%2Fapi.md");
  } finally { mounted.cleanup(); }
});

test("返回已阅读文档时恢复历史滚动位置", async () => {
  const mounted = await mount();
  try {
    const { window, document } = mounted;
    window.scrollY = 640;
    window.dispatchEvent(new window.Event("scroll"));
    assert.equal(window.history.state.docskitScroll.y, 640);
    document.querySelector('[data-doc-path="guide/api.md"]').click();
    await delay();
    const calls = [];
    window.scrollTo = (options) => calls.push(options);
    window.history.replaceState({ docskitScroll: { x: 0, y: 640 } }, "", "/?doc=guide%2Fintro.md");
    window.dispatchEvent(new window.PopStateEvent("popstate", { state: window.history.state }));
    await delay();
    assert.equal(calls.at(-1).top, 640);
  } finally { mounted.cleanup(); }
});

test("搜索弹层隔离背景，移动端跳转后聚焦正文并同步API主题", async () => {
  const themes = [];
  const mounted = await mount({ width: 600, api: { unmount() {}, updateTheme(theme) { themes.push(theme); } } });
  try {
    const { document } = mounted;
    document.querySelector('[data-action="open-search"]').click();
    assert.equal(document.querySelector(".app-shell").hasAttribute("inert"), true);
    document.querySelector('[data-action="close-search"]').click();
    assert.equal(document.querySelector(".app-shell").hasAttribute("inert"), false);
    document.querySelector('[data-action="toggle-theme"]').click();
    assert.equal(themes.at(-1), "dark");
    document.querySelector('[data-action="toggle-sidebar"]').click();
    document.querySelector('[data-doc-path="guide/api.md"]').click();
    await delay();
    assert.equal(document.activeElement, document.querySelector("#doc-content"));
    assert.equal(document.querySelector("#sidebar").hasAttribute("inert"), true);
  } finally { mounted.cleanup(); }
});

test("API增强失败不破坏正文并可重试，切文档清理旧实例", async () => {
  let mounts = 0;
  let unmounts = 0;
  const mounted = await mount({ api: { unmount() { unmounts += 1; }, mount: async () => { mounts += 1; if (mounts === 1) throw new Error("组件加载失败"); } }, response: (endpoint) => endpoint.includes("path=guide%2Fintro.md") ? { ok: true, json: async () => ({ ...documentData(), apiReference: { path: "openapi.yaml" } }) } : null });
  try {
    await delay();
    assert.ok(mounted.document.querySelector(".markdown-body h2"));
    assert.equal(mounted.document.getElementById("api-reference"), null);
    assert.ok(mounted.document.getElementById("docskit-api-reference"));
    assert.ok(mounted.document.querySelector('#page-actions a[href="#docskit-api-reference"]'));
    assert.match(mounted.document.querySelector(".api-reference").textContent, /API 参考暂时无法加载/);
    mounted.document.querySelector(".api-reference button").click();
    await delay();
    assert.equal(mounts, 2);
    mounted.document.querySelector('[data-doc-path="guide/api.md"]').click();
    await delay();
    assert.ok(unmounts >= 2);
  } finally { mounted.cleanup(); }
});

test("文档全局样式不会覆盖API组件的填充图标和代码排版", () => {
  const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  const dom = new JSDOM(`<style>${css}</style><svg id="document-icon"></svg><code id="document-code">示例</code><section class="api-reference"><svg id="api-icon" fill="currentColor"></svg><code id="api-code">示例</code></section>`);
  try {
    const { window } = dom;
    const style = (id) => window.getComputedStyle(window.document.getElementById(id));
    assert.equal(style("document-icon").fill, "rgba(0, 0, 0, 0)");
    assert.notEqual(style("api-icon").fill, style("document-icon").fill);
    assert.equal(style("document-code").padding, "2px 5px");
    assert.notEqual(style("api-code").padding, "2px 5px");
  } finally { dom.window.close(); }
});

test("主脚本暴露统一图标函数，代码块与图片查看器渲染真实图标", async () => {
  const mounted = await mount();
  try {
    const { window } = mounted;
    // 客户端功能模块约定通过 window.iconSvg 复用图标；缺失时查看器会渲染空按钮。
    assert.equal(typeof window.iconSvg, "function");
    assert.match(window.iconSvg("maximize", "test-icon"), /^<svg class="test-icon"/);
    window.eval(fs.readFileSync(path.join(root, "client-viewer.js"), "utf8"));
    const article = window.document.createElement("article");
    article.innerHTML = '<div class="markdown-body"><div class="code-block markdown-code"><div class="code-header"><span>示例</span></div><pre class="markdown-code__pre"><code class="markdown-code__content"><span class="markdown-code__line">const a = 1;</span></code></pre></div><img src="https://docs.test/a.png" alt="图 A" /></div>';
    // 查看器通过 document 级事件委托打开图片，需要挂载到真实文档。
    window.document.body.append(article);
    window.DocsKitViewer.enhance(article);
    assert.match(article.querySelector('[data-action="code-fullscreen"]').innerHTML, /<svg[^>]*class="code-viewer-icon"/);
    assert.match(article.querySelector('[data-action="code-collapse"]').innerHTML, /<svg[^>]*class="code-viewer-icon"/);
    article.querySelector("img").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    const overlay = window.document.querySelector(".media-lightbox");
    for (const label of ["放大", "缩小", "重置视图", "顺时针旋转", "逆时针旋转", "下载原图", "关闭预览"]) {
      assert.match(overlay.querySelector(`[aria-label="${label}"]`).innerHTML, /<svg[^>]*class="media-lightbox__icon"/, `${label} 图标缺失`);
    }
    overlay.querySelector(".media-lightbox__close").click();
  } finally { mounted.cleanup(); }
});

test("文档操作区提供个人批注入口并可打开面板", async () => {
  const mounted = await mount();
  try {
    const { document } = mounted;
    const button = document.querySelector('#page-actions [data-action="open-annotations"]');
    assert.ok(button);
    assert.equal(button.getAttribute("aria-label"), "文档批注");
    assert.ok(button.querySelector("svg.page-action__icon"));
    button.click();
    const panel = document.querySelector(".annotation-panel");
    assert.equal(panel.hidden, false);
    assert.match(panel.textContent, /选中正文文字即可添加批注/);
    document.querySelector(".annotation-panel__close").click();
    assert.equal(panel.hidden, true);
  } finally { mounted.cleanup(); }
});

test("宽表保留独立滚动边界且表头不被挤成竖排", () => {
  const { renderMarkdown } = require("../markdown");
  const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  const source = fs.readFileSync(path.join(root, "docs/api/http/search.md"), "utf8");
  const html = renderMarkdown(source).html;
  const dom = new JSDOM(`<style>${css}</style><main class="main-content" style="width:390px"><div class="content-wrap"><article class="doc-article"><section class="markdown-section"><div class="markdown-body">${html}</div></section></article></div></main>`);
  try {
    const { window } = dom;
    const wrap = window.document.querySelector(".markdown-table-wrap");
    assert.equal(wrap.querySelectorAll("thead th").length, 6);
    const style = window.getComputedStyle(wrap);
    assert.equal(style.overflowX, "auto");
    assert.equal(style.maxWidth, "100%");
    assert.equal(style.minWidth, "0px");
    assert.equal(window.getComputedStyle(wrap.querySelector("th")).whiteSpace, "nowrap");
    assert.equal(window.getComputedStyle(wrap.querySelector("table")).minWidth, "440px");
    assert.equal(window.getComputedStyle(wrap.querySelector("td:last-child")).whiteSpace, "normal");
  } finally { dom.window.close(); }
});

test("Mermaid 渲染期间保留可测量布局并在完成后显示图表", async () => {
  const states = [];
  const mermaid = {
    initialize() {},
    async run({ nodes }) {
      for (const node of nodes) {
        states.push(node.closest(".markdown-diagram")?.classList.contains("is-rendering"));
        node.innerHTML = '<svg viewBox="0 0 100 50"><rect width="100" height="50"></rect></svg>';
      }
    }
  };
  const mounted = await mount({
    mermaid,
    response: (endpoint) => {
      if (!endpoint.startsWith("/api/document")) return null;
      return { ok: true, json: async () => ({ ...documentData(), html: '<div class="code-block markdown-code markdown-diagram" data-language="mermaid"><div class="markdown-mermaid__source" data-mermaid-source>graph TD</div><pre class="markdown-mermaid__fallback"><code>graph TD</code></pre></div>' }) };
    }
  });
  try {
    await delay();
    const diagram = mounted.document.querySelector(".markdown-diagram");
    // Mermaid 执行时必须已经处于保留布局的渲染状态，否则文本测量会失败。
    assert.deepEqual(states, [true]);
    assert.equal(diagram.classList.contains("is-rendering"), false);
    assert.equal(diagram.classList.contains("is-rendered"), true);
    assert.ok(diagram.querySelector(".markdown-mermaid__source svg"));
  } finally { mounted.cleanup(); }
});

test("Mermaid 渲染失败时退出渲染状态并保留源码回退", async () => {
  const mermaid = {
    initialize() {},
    async run() { throw new Error("图表语法错误"); }
  };
  const mounted = await mount({
    mermaid,
    response: (endpoint) => {
      if (!endpoint.startsWith("/api/document")) return null;
      return { ok: true, json: async () => ({ ...documentData(), html: '<div class="code-block markdown-code markdown-diagram" data-language="mermaid"><div class="markdown-mermaid__source" data-mermaid-source>graph TD</div><pre class="markdown-mermaid__fallback"><code>graph TD</code></pre></div>' }) };
    }
  });
  try {
    await delay();
    const diagram = mounted.document.querySelector(".markdown-diagram");
    assert.equal(diagram.classList.contains("is-rendering"), false);
    assert.equal(diagram.classList.contains("is-render-error"), true);
    assert.equal(diagram.classList.contains("is-rendered"), false);
    assert.ok(diagram.querySelector(".markdown-mermaid__fallback"));
  } finally { mounted.cleanup(); }
});

test("Mermaid 渲染状态切换源码容器可见性并隔离图标样式", () => {
  const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  const dom = new JSDOM(`<style>${css}</style>
    <div id="rendering" class="markdown-diagram is-rendering"><div id="rendering-source" class="markdown-mermaid__source"></div><pre id="rendering-fallback" class="markdown-mermaid__fallback"></pre></div>
    <div id="rendered" class="markdown-diagram is-rendered"><div id="rendered-source" class="markdown-mermaid__source"><svg id="rendered-svg"></svg></div><pre id="rendered-fallback" class="markdown-mermaid__fallback"></pre></div>
    <div id="failed" class="markdown-diagram is-render-error"><div id="failed-source" class="markdown-mermaid__source"></div><pre id="failed-fallback" class="markdown-mermaid__fallback"></pre></div>`);
  try {
    const { window } = dom;
    const style = (id) => window.getComputedStyle(window.document.getElementById(id));
    // 渲染期间必须保持 display:block 参与布局，只用 visibility 隐藏视觉内容。
    assert.equal(style("rendering-source").display, "block");
    assert.equal(style("rendering-source").visibility, "hidden");
    assert.equal(style("rendering-fallback").display, "none");
    assert.equal(style("rendered-source").display, "block");
    assert.equal(style("rendered-source").visibility, "visible");
    assert.equal(style("rendered-fallback").display, "none");
    // 失败时回到默认源码回退。
    assert.equal(style("failed-source").display, "none");
    assert.equal(style("failed-fallback").display, "block");
    // 全局 SVG 图标规则会把 fill 设为 none，图表 SVG 必须恢复自身主题值。
    assert.notEqual(style("rendered-svg").fill, "none");
    assert.match(css, /\.markdown-diagram svg[^{]*\{[^}]*fill:\s*initial/);
    // 媒体查看器中的图表克隆同样需要恢复 Mermaid 自身样式。
    assert.match(css, /\.media-lightbox__canvas svg[^{]*\{[^}]*fill:\s*initial/);
    // 浅色主题图表在深色全屏背景上需要白底，黑色连线和文字才可见。
    assert.match(css, /\.media-lightbox__canvas svg[^{]*\{[^}]*background:\s*#fff/);
  } finally { dom.window.close(); }
});

test("代码块中的公式使用浅色前景并适配打印", () => {
  const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  // 代码块是深色底，公式必须继承浅色代码前景，否则对比度不足。
  assert.match(css, /\.code-block \.markdown-math--block[^{]*\{[^}]*color:\s*var\(--code-text\)/);
  // 打印主题把代码前景固定为 #111、背景固定为 #fff，公式随变量切换为纸面配色。
  assert.match(css, /@media print[\s\S]*?--code-bg: #fff;[\s\S]*?--code-text: #111;/);
});

test("任务列表隐藏列表标记并让复选框对齐第一行", () => {
  const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  const dom = new JSDOM(`<style>${css}</style><div class="markdown-body"><ul><li id="item" class="task-list-item"><label id="label" class="task-item"><input id="box" type="checkbox" disabled checked />任务文字</label></li></ul></div>`);
  try {
    const { window } = dom;
    const style = (id) => window.getComputedStyle(window.document.getElementById(id));
    // 任务项用复选框代替列表标记，避免圆点/数字与复选框重复。
    assert.match(css, /\.markdown-body li\.task-list-item[^{]*\{[^}]*list-style:\s*none/);
    // 长文本换行时复选框保持在第一行，而不是垂直居中于整段文字。
    assert.equal(style("label").display, "flex");
    assert.equal(style("label").alignItems, "flex-start");
    assert.notEqual(style("box").marginTop, "0px");
  } finally { dom.window.close(); }
});

test("返回已访问文档复用缓存，不再重复请求文档接口", async () => {
  const mounted = await mount();
  try {
    const { document, requests } = mounted;
    const documentRequests = () => requests.filter((url) => url.startsWith("/api/document")).length;
    const before = documentRequests();
    document.querySelector('[data-doc-path="guide/api.md"]').click();
    await delay();
    assert.equal(documentRequests(), before + 1);
    // 返回首屏文档：首屏加载时已写入缓存，应直接渲染而不发请求。
    document.querySelector('#sidebar [data-doc-path="guide/intro.md"]').click();
    await delay();
    assert.equal(documentRequests(), before + 1);
    assert.equal(document.querySelector("#doc-content h2").textContent, "认证");
    // 再次进入接口文档同样复用缓存。
    document.querySelector('[data-doc-path="guide/api.md"]').click();
    await delay();
    assert.equal(documentRequests(), before + 1);
  } finally { mounted.cleanup(); }
});
