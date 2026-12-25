"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { JSDOM } = require("jsdom");

const markdown = require("../markdown");
const api = require("../client-api");
const apiHeaders = require("../client-api-headers");
const apiOperations = require("../client-api-operations");
const codeBlock = require("../code-block-core");
const { createSwaggerWindow, waitFor, button } = require("./helpers/swagger");
const { readStyles } = require("./helpers/styles");

const ROOT_DIR = path.resolve(__dirname, "..");

function extractPrintRules(css) {
  const dom = new JSDOM(`<style>${css}</style>`);
  try {
    const rules = [];
    for (const sheet of dom.window.document.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (rule.type === 4 && /print/i.test(rule.conditionText || "")) {
          for (const inner of rule.cssRules) rules.push(inner.cssText);
        }
      }
    }
    return rules.join("\n");
  } finally {
    dom.window.close();
  }
}

// ---------- Group 7: Client API Debugging & Swagger UI (#7, #8, #9, #10, #36, #51, #53, #54) ----------

test("#7: 自定义 Base URL 正确替换操作级与路径级服务器前缀并保留操作路径", async (t) => {
  const { window, container } = createSwaggerWindow(t, "https://docs.test/api.html");
  const calls = [];
  window.fetch = async (input) => {
    calls.push(String(input));
    return new Response('{"ok":true}', { headers: { "Content-Type": "application/json" } });
  };
  const spec = {
    openapi: "3.0.3",
    info: { title: "Servers", version: "1" },
    servers: [{ url: "/public" }],
    paths: {
      "/items": {
        get: {
          servers: [{ url: "/department" }],
          responses: { "200": { description: "ok" } }
        }
      }
    }
  };
  const baseUrlState = { value: "https://docs.test/staging" };
  const config = api.createConfiguration({ spec, connectSources: [] }, { window, baseUrlState });
  window.SwaggerUIBundle({ ...config, domNode: container, docExpansion: "full", syntaxHighlight: { activated: false } });
  await waitFor(() => button(container, "Try it out"), "调试按钮未就绪");
  button(container, "Try it out").click();
  await waitFor(() => button(container, "Execute"), "Execute 按钮未就绪");
  button(container, "Execute").click();
  await waitFor(() => calls.length === 1, "未捕获请求");
  assert.equal(calls[0], "https://docs.test/staging/items");
});

test("#8/#10: 调试历史结合 OpenAPI securitySchemes 脱敏、不持久化敏感响应，并按 UTF-8 字节截断与控容", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://docs.test/" });
  const { window } = dom;
  try {
    const spec = {
      openapi: "3.0.3",
      components: {
        securitySchemes: {
          customHeader: { type: "apiKey", in: "header", name: "X-Custom-Badge" },
          customQuery: { type: "apiKey", in: "query", name: "badge_code" }
        }
      },
      paths: {}
    };
    const secretVal = "SYNTH_SECRET_VALUE_42";
    const resp = new Response(JSON.stringify({ secret: secretVal, note: "sensitive" }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
    });
    await apiOperations.recordResponse(window, {
      documentPath: "api.md",
      method: "GET",
      url: `https://api.test/items?badge_code=${secretVal}&page=2`,
      status: 200,
      statusText: "OK",
      headers: resp.headers,
      requestHeaders: [["X-Custom-Badge", secretVal], ["X-Request-Id", "req-1"]],
      response: resp,
      spec,
      durationMs: 4
    });
    const rawStored = window.localStorage.getItem(apiOperations.HISTORY_STORAGE_KEY);
    assert.equal(rawStored.includes(secretVal), false, "持久化历史不得包含凭据或敏感响应");
    const history = apiOperations.readHistory(window);
    assert.equal(history[0].bodyRedacted, true);
    assert.equal(history[0].body, "");
    assert.match(history[0].path, /badge_code=REDACTED/);
    assert.deepEqual(history[0].requestHeaders, [["X-Request-Id", "req-1"]]);

    // #10: 多字节中文按 UTF-8 字节数（256 KiB）截断，不产生截断乱码 U+FFFD。
    apiOperations.clearHistory(window);
    const cjk = "中".repeat(100000); // 300,000 UTF-8 bytes > 262,144 bytes
    const cjkResp = new Response(cjk, { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    await apiOperations.recordResponse(window, {
      documentPath: "api.md",
      method: "GET",
      url: "https://api.test/cjk",
      status: 200,
      statusText: "OK",
      headers: cjkResp.headers,
      requestHeaders: [],
      response: cjkResp,
      durationMs: 2
    });
    const cjkEntry = apiOperations.readHistory(window)[0];
    assert.equal(cjkEntry.truncated, true);
    assert.ok(Buffer.byteLength(cjkEntry.body, "utf8") <= apiOperations.MAX_BODY_BYTES);
    assert.equal(cjkEntry.body.includes("\uFFFD"), false);
  } finally {
    window.close();
  }
});

test("#9/#54: 多标签操作去重且单选唯一，DOM 重建后 MutationObserver 自动恢复隐藏筛选", async (t) => {
  const { window, container } = createSwaggerWindow(t);
  window.DocsKitCodeBlockCore = codeBlock;
  const spec = {
    openapi: "3.0.3",
    info: { title: "MultiTag", version: "1" },
    paths: {
      "/one": { get: { tags: ["A", "B"], responses: { "200": { description: "ok" } } } },
      "/two": { get: { tags: ["B"], responses: { "200": { description: "ok" } } } }
    }
  };
  const toolbarHost = window.document.createElement("div");
  container.before(toolbarHost);
  const config = api.createConfiguration({ spec }, { window });
  window.SwaggerUIBundle({ ...config, domNode: container, docExpansion: "full", syntaxHighlight: { activated: false } });
  await waitFor(() => container.querySelectorAll(".opblock").length === 3, "Swagger 多标签节点未渲染");

  const tools = apiOperations.create({
    window,
    container,
    toolbarHost,
    documentPath: "api.md",
    spec,
    baseUrlState: { value: "" },
    defaultBaseUrl: config.defaultBaseUrl,
    allowedOrigins: config.allowedOrigins
  });
  try {
    tools.start();
    const options = Array.from(toolbarHost.querySelectorAll('.api-operation-field [role="option"]'));
    assert.equal(options.length, 2, "#54: 重复标签的同一操作应去重为单一选项");
    assert.equal(options.filter((el) => el.getAttribute("aria-selected") === "true").length, 1);
    const visibleBlocks = Array.from(container.querySelectorAll(".opblock")).filter((el) => !el.hidden);
    assert.equal(visibleBlocks.length, 1, "#54: 同时只展示一个主调试面板");

    // #9: 模拟 Swagger 重建已隐藏的 /two 节点，无需用户再次点击即可自动隐藏。
    const hiddenBlock = Array.from(container.querySelectorAll(".opblock")).find((el) => el.hidden);
    const rebuilt = hiddenBlock.cloneNode(true);
    rebuilt.hidden = false;
    hiddenBlock.replaceWith(rebuilt);
    await waitFor(() => rebuilt.hidden === true, "#9: 重建的隐藏接口节点应自动恢复隐藏");
  } finally {
    tools.unmount();
  }
});

test("#36/#51: 空占位请求头不进入发送集合，累计超 12 KiB 展示行级与汇总提示并随修改更新", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://docs.test/" });
  const { window } = dom;
  try {
    const state = apiHeaders.createState({ window, documentPath: "api.md" });
    state.addEntry();
    assert.deepEqual(apiHeaders.toRequestHeaders(state.entries), []);
    const merged = apiHeaders.mergeRequestHeaders({ headers: { Accept: "application/json" } }, state.entries);
    assert.deepEqual(merged.headers, { Accept: "application/json" });
    assert.doesNotThrow(() => new Request("https://example.invalid/", { headers: merged.headers }));

    state.clear();
    const editor = apiHeaders.createEditor({ window, state });
    window.document.body.append(editor.element);
    for (const name of ["X-First", "X-Second", "X-Third", "X-Last"]) {
      state.addEntry({ name, value: "a".repeat(3200) });
    }
    // 重新渲染编辑器列表以反映编程式添加的行。
    editor.destroy();
    editor.element.remove();
    const editor2 = apiHeaders.createEditor({ window, state });
    window.document.body.append(editor2.element);
    const rows = editor2.element.querySelectorAll(".api-header-row");
    assert.equal(rows[3].classList.contains("is-over-budget"), true);
    assert.equal(rows[3].querySelector(".api-header-row__error").hidden, false);
    assert.equal(editor2.element.querySelector(".api-headers__budget-error").hidden, false);

    // 停用第一条后，第四条立即解除超限并生效。
    state.updateEntry(state.entries[0].id, { enabled: false });
    assert.equal(rows[3].classList.contains("is-over-budget"), false);
    assert.equal(editor2.element.querySelector(".api-headers__budget-error").hidden, true);
    assert.equal(apiHeaders.toRequestHeaders(state.entries).length, 3);
    editor2.destroy();
  } finally {
    window.close();
  }
});

test("#53: 停用、删除或改名自定义请求头后，复制示例立即移除旧头并恢复原始合同头", async (t) => {
  const { window, container } = createSwaggerWindow(t);
  window.fetch = async () => new Response("ok", { headers: { "Content-Type": "text/plain" } });
  const headerState = apiHeaders.createState({ window, documentPath: "api.md" });
  const team = headerState.addEntry({ name: "X-Team", value: "paper" });
  const envOverride = headerState.addEntry({ name: "X-Env", value: "dev" });
  const spec = {
    openapi: "3.0.3",
    info: { title: "SnippetSync", version: "1" },
    servers: [{ url: "/" }],
    paths: {
      "/items": {
        get: {
          parameters: [{ name: "X-Env", in: "header", required: true, schema: { type: "string", default: "prod" } }],
          responses: { "200": { description: "ok" } }
        }
      }
    }
  };
  const config = api.createConfiguration({ spec }, { window, headerState });
  window.SwaggerUIBundle({ ...config, domNode: container, docExpansion: "full", syntaxHighlight: { activated: false } });
  await waitFor(() => button(container, "Try it out"), "Try it out 未渲染");
  button(container, "Try it out").click();
  await waitFor(() => button(container, "Execute"), "Execute 未渲染");
  button(container, "Execute").click();
  const copyText = () => container.querySelector(".request-snippets .copy-button")?.dataset.copy || "";
  await waitFor(() => copyText().includes("X-Team") && copyText().includes("dev"), "首次示例未包含自定义头");

  headerState.updateEntry(team.id, { enabled: false });
  headerState.removeEntry(envOverride.id);
  await waitFor(() => !copyText().includes("X-Team") && copyText().includes("prod"), "停用删除后未恢复基础头");

  button(container, "JavaScript (Node.js)").click();
  await waitFor(() => copyText().includes("fetch("), "未切换到 JS 示例");
  assert.equal(copyText().includes("X-Team"), false);
  assert.ok(copyText().includes("prod"));

  button(container, "Python").click();
  await waitFor(() => copyText().includes("import requests"), "未切换到 Python 示例");
  assert.equal(copyText().includes("X-Team"), false);
  assert.ok(copyText().includes("prod"));
});

// ---------- Group 8: Client Reader UI, Print, Export & Static Resilience ----------

test("#13: 同源不同基路径的两个文档站按站点分区隔离批注、收藏与最近浏览", () => {
  const annotationSrc = fs.readFileSync(path.join(ROOT_DIR, "client-annotation.js"), "utf8");
  const librarySrc = fs.readFileSync(path.join(ROOT_DIR, "client-library.js"), "utf8");
  const sharedStorage = new Map();
  const makeStorage = () => ({
    getItem: (k) => (sharedStorage.has(k) ? sharedStorage.get(k) : null),
    setItem: (k, v) => { sharedStorage.set(k, String(v)); },
    removeItem: (k) => { sharedStorage.delete(k); }
  });
  const mountSite = (base) => {
    const dom = new JSDOM(`<!doctype html><html><body><script id="docskit-static-data" type="application/json">${JSON.stringify({ staticBuild: { base } })}</script></body></html>`, {
      url: `https://docs.test${base}guide/intro.html`,
      runScripts: "outside-only"
    });
    Object.defineProperty(dom.window, "localStorage", { configurable: true, value: makeStorage() });
    dom.window.eval(annotationSrc);
    dom.window.eval(librarySrc);
    return dom;
  };
  const siteA = mountSite("/site-a/");
  const siteB = mountSite("/site-b/");
  try {
    siteA.window.DocsKitAnnotation.addAnnotation({ path: "guide/intro.md", quote: "正文", prefix: "", suffix: "", start: 0, end: 2, note: "A 站笔记" });
    siteA.window.DocsKitLibrary.toggleFavorite({ path: "guide/intro.md", title: "A 站文档" });
    siteA.window.DocsKitLibrary.recordVisit({ path: "guide/intro.md", title: "A 站文档" });

    assert.equal(siteA.window.DocsKitAnnotation.listAnnotations("guide/intro.md").length, 1);
    assert.equal(siteB.window.DocsKitAnnotation.listAnnotations("guide/intro.md").length, 0);
    assert.equal(siteB.window.DocsKitLibrary.isFavorite("guide/intro.md"), false);
    assert.equal(siteB.window.DocsKitLibrary.listRecent().length, 0);
  } finally {
    siteA.window.close();
    siteB.window.close();
  }
});

test("#18/#68: 超过 200 处重复引文时准确锚定原始位置，原文改为链接时不包裹链接并标记原文已变更", () => {
  const annotationSrc = fs.readFileSync(path.join(ROOT_DIR, "client-annotation.js"), "utf8");
  const paragraphs = Array.from({ length: 202 }, (_, i) => `<p id="p${i + 1}">重复引文</p>`).join("");
  const dom = new JSDOM(`<!doctype html><html><body><article id="article"><div class="markdown-body">${paragraphs}</div></article></body></html>`, {
    url: "https://docs.test/doc.md",
    runScripts: "outside-only"
  });
  try {
    dom.window.eval(annotationSrc);
    const article = dom.window.document.getElementById("article");
    const targetStart = 200 * "重复引文".length; // 第 201 段
    dom.window.DocsKitAnnotation.addAnnotation({
      path: "doc.md",
      quote: "重复引文",
      prefix: "重复引文重复引文",
      suffix: "重复引文",
      start: targetStart,
      end: targetStart + 4,
      note: "第 201 段批注"
    });
    dom.window.DocsKitAnnotation.enhance(article, "doc.md");
    const mark = article.querySelector(".annotation-highlight");
    assert.ok(mark);
    assert.equal(mark.closest("p").id, "p201");

    // #68: 原文改为 Markdown 链接后恢复批注不包裹 <a>，点击链接不被拦截。
    const dom2 = new JSDOM('<!doctype html><html><body><article id="article"><div class="markdown-body"><p>Read the <a id="link" href="/?doc=guide.md">manual</a>.</p></div></article></body></html>', {
      url: "https://docs.test/a.md",
      runScripts: "outside-only"
    });
    try {
      dom2.window.eval(annotationSrc);
      dom2.window.DocsKitAnnotation.addAnnotation({
        path: "a.md",
        quote: "manual",
        prefix: "Read the ",
        suffix: ".",
        start: 9,
        end: 15,
        note: "链接测试"
      });
      dom2.window.DocsKitAnnotation.enhance(dom2.window.document.getElementById("article"), "a.md");
      assert.equal(dom2.window.document.querySelector(".annotation-highlight"), null);
      const evt = new dom2.window.MouseEvent("click", { bubbles: true, cancelable: true });
      dom2.window.document.getElementById("link").dispatchEvent(evt);
      assert.equal(evt.defaultPrevented, false);
    } finally {
      dom2.window.close();
    }
  } finally {
    dom.window.close();
  }
});

test("#20/#22: 重复打开设置与文档库只保留单一对话框；存储拒写时字号和换行仍在当前页生效并提示", () => {
  const readingSrc = fs.readFileSync(path.join(ROOT_DIR, "client-reading.js"), "utf8");
  const librarySrc = fs.readFileSync(path.join(ROOT_DIR, "client-library.js"), "utf8");
  const dom = new JSDOM("<!doctype html><html><body><div id='top'></div></body></html>", {
    url: "https://docs.test/",
    runScripts: "outside-only"
  });
  try {
    const { window } = dom;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem: () => {} }
    });
    window.eval(readingSrc);
    window.eval(librarySrc);
    const top = window.document.getElementById("top");
    window.DocsKitReading.renderTopbar(top);
    window.DocsKitLibrary.renderTopbar(top);

    // #20: 连续点击两次只保留一个对话框，单次 Esc 即关闭。
    const libBtn = top.querySelector('[data-action="open-library"]');
    libBtn.click();
    libBtn.click();
    assert.equal(window.document.querySelectorAll(".library-panel").length, 1);
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(window.document.querySelector(".library-panel").hidden, true);

    const setBtn = top.querySelector('[data-action="open-reading-settings"]');
    setBtn.click();
    setBtn.click();
    assert.equal(window.document.querySelectorAll(".reading-panel").length, 1);

    // #22: localStorage.setItem 抛错时字号与换行仍即时更新 DOM 与面板并展示提示。
    assert.equal(window.DocsKitReading.setFontSize(20), 20);
    assert.equal(window.document.documentElement.style.getPropertyValue("--reading-font-size"), "20px");
    assert.equal(window.DocsKitReading.setCodeWrap(true), true);
    assert.equal(window.document.body.classList.contains("code-wrap"), true);
    assert.equal(window.document.querySelector(".reading-panel__notice").hidden, false);
  } finally {
    dom.window.close();
  }
});

test("#35/#72: 文内查找支持跨行内格式短语并计为 1 处，关闭查找不销毁内部新建的批注高亮", () => {
  const findSrc = fs.readFileSync(path.join(ROOT_DIR, "client-find.js"), "utf8");
  const annSrc = fs.readFileSync(path.join(ROOT_DIR, "client-annotation.js"), "utf8");
  const dom = new JSDOM('<!doctype html><html><body><article id="article"><div class="markdown-body"><p id="p1">Go <strong>to</strong> <a href="#">settings</a> and manual.</p><p id="p2">Separate paragraph.</p></div></article></body></html>', {
    url: "https://docs.test/doc.md",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  try {
    const { window } = dom;
    window.eval(findSrc);
    window.eval(annSrc);
    window.DocsKitAnnotation.enhance(window.document.getElementById("article"), "doc.md");

    // #35: 跨 <strong> 和 <a> 匹配短语计为 1/1，不跨段落合并。
    window.DocsKitFind.open();
    const input = window.document.querySelector(".find-bar input");
    input.value = "Go to settings";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(window.document.querySelector(".find-bar__count").textContent, "1/1");
    assert.ok(window.document.querySelector("#p1 strong mark.find-highlight"));

    input.value = "manual.Separate";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(window.document.querySelector(".find-bar__count").textContent, "0/0");

    // #72: 在查找高亮内部添加批注，关闭查找后批注高亮保留完好。
    input.value = "manual";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    const findMark = window.document.querySelector("mark.find-highlight");
    assert.ok(findMark);
    const range = window.document.createRange();
    range.selectNodeContents(findMark.firstChild);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    window.document.dispatchEvent(new window.Event("selectionchange"));
    window.document.querySelector('.annotation-toolbar [aria-label="添加批注"]').click();
    const textarea = window.document.querySelector(".annotation-editor textarea");
    textarea.value = "查找内新建批注";
    textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
    window.document.querySelector('.annotation-editor [aria-label="保存批注"]').click();
    assert.equal(window.document.querySelectorAll("mark.annotation-highlight").length, 1);

    window.DocsKitFind.close();
    assert.equal(window.document.querySelectorAll("mark.find-highlight").length, 0);
    assert.equal(window.document.querySelectorAll("mark.annotation-highlight").length, 1);
    assert.equal(window.document.querySelector("mark.annotation-highlight").textContent, "manual");
  } finally {
    dom.window.close();
  }
});

test("#41/#47/#48: 普通图片支持键盘预览，带链接图片保留导航，动态原图下载建议真实文件名", () => {
  const viewerSrc = fs.readFileSync(path.join(ROOT_DIR, "client-viewer.js"), "utf8");
  const rendered = markdown.renderMarkdown(
    "[![Logo](figures/logo.png)](guide.md)\n\n![图一](figures/diagram-one.png)\n\n![中文图](figures/架构%20图.png)\n",
    "index.md"
  );
  const dom = new JSDOM(`<!doctype html><html><body><article id="article"><div class="markdown-body">${rendered.html}</div></article></body></html>`, {
    url: "https://docs.test/",
    runScripts: "outside-only"
  });
  try {
    const { window } = dom;
    window.eval(viewerSrc);
    window.DocsKitViewer.enhance(window.document.getElementById("article"));

    const imgs = Array.from(window.document.querySelectorAll(".markdown-body img"));
    const [linkedImg, img1] = imgs;
    // #47: 带链接的图片不拦截点击、不加 is-zoomable。
    assert.equal(linkedImg.classList.contains("is-zoomable"), false);
    const clickEvt = new window.MouseEvent("click", { bubbles: true, cancelable: true });
    linkedImg.dispatchEvent(clickEvt);
    assert.equal(clickEvt.defaultPrevented, false);
    assert.equal(window.document.querySelector(".media-lightbox"), null);

    // #41: 无链接普通图片可 Tab 聚焦并通过 Enter 打开、Escape 归还焦点。
    assert.equal(img1.tabIndex, 0);
    assert.equal(img1.getAttribute("role"), "button");
    img1.focus();
    img1.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    const overlay = window.document.querySelector(".media-lightbox");
    assert.equal(overlay.hidden, false);

    // #48: 动态站 /api/asset?path=... 下载建议文件名应为真实文件名而非 asset。
    assert.equal(overlay.querySelector(".media-lightbox__download").download, "diagram-one.png");
    overlay.querySelector(".media-lightbox__nav--next").click();
    assert.equal(overlay.querySelector(".media-lightbox__download").download, "架构 图.png");

    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(overlay.hidden, true);
    assert.equal(window.document.activeElement, img1);
  } finally {
    dom.window.close();
  }
});

test("#50/#74/#75: 屏幕折叠隐藏代码/公式/Mermaid，打印展开折叠块并隐藏文档库与设置面板", () => {
  const css = readStyles();
  const printCss = extractPrintRules(css);
  const html = markdown.renderMarkdown("```js\nconst a = 1;\n```\n\n```math\n\\frac{a}{b}\n```\n\n```mermaid\ngraph TD\nA-->B\n```\n", "doc.md").html;

  // 屏幕态 (#74): is-collapsed 隐藏所有三类围栏正文。
  const screenDom = new JSDOM(`<style>${css}</style><div class="markdown-body">${html}</div>`);
  try {
    const blocks = Array.from(screenDom.window.document.querySelectorAll(".code-block"));
    assert.equal(blocks.length, 3);
    blocks[2].classList.add("is-rendered");
    for (const block of blocks) block.classList.add("is-collapsed");
    assert.equal(screenDom.window.getComputedStyle(blocks[0].querySelector(".markdown-code__pre")).display, "none");
    assert.equal(screenDom.window.getComputedStyle(blocks[1].querySelector(".markdown-math--block")).display, "none");
    assert.equal(screenDom.window.getComputedStyle(blocks[2].querySelector(".markdown-mermaid__source")).display, "none");
  } finally {
    screenDom.window.close();
  }

  // 打印态 (#50 & #75): 折叠块在打印中恢复可见，文档库/设置/LLM 面板全部隐藏。
  const printDom = new JSDOM(`<style>${css}\n${printCss}</style><div class="markdown-body">${html}</div><div class="library-panel"></div><div class="reading-panel"></div><div class="llm-tools-panel"></div>`);
  try {
    const blocks = Array.from(printDom.window.document.querySelectorAll(".code-block"));
    blocks[2].classList.add("is-rendered");
    for (const block of blocks) block.classList.add("is-collapsed");
    assert.equal(printDom.window.getComputedStyle(blocks[0].querySelector(".markdown-code__pre")).display, "block");
    assert.equal(printDom.window.getComputedStyle(blocks[1].querySelector(".markdown-math--block")).display, "block");
    assert.equal(printDom.window.getComputedStyle(blocks[2].querySelector(".markdown-mermaid__source")).display, "block");
    assert.equal(printDom.window.getComputedStyle(printDom.window.document.querySelector(".library-panel")).display, "none");
    assert.equal(printDom.window.getComputedStyle(printDom.window.document.querySelector(".reading-panel")).display, "none");
    assert.equal(printDom.window.getComputedStyle(printDom.window.document.querySelector(".llm-tools-panel")).display, "none");
  } finally {
    printDom.window.close();
  }
});

test("#16/#76/#77: popstate 取消未完成跳转、离线 HTML 公式转为单一 MathML、静态页 bootstrap 失败保留正文并可重试恢复", async () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
  const scripts = ["search-core.js", "code-block-core.js", "client-search.js", "client-navigation.js", "document-view.js", "client-annotation.js", "client-reading.js", "client-llm-tools.js", "script.js"];
  const delay = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

  // #16 & #76: 动态模式测试 popstate 取消延迟 B 跳转 + 数学公式离线 HTML 导出。
  let releaseDocB;
  const docAMd = "# 文档 A\n\n## 章节\n\n行内 $x^2 + 1$\n\n```math\n\\frac{a}{b}\n```\n";
  const docA = { path: "a.md", title: "文档 A", updatedAt: "2026-01-01", ...markdown.renderMarkdown(docAMd, "a.md") };
  const docB = { path: "b.md", title: "文档 B", updatedAt: "2026-01-01", ...markdown.renderMarkdown("# 文档 B\n\n正文 B", "b.md") };
  const dom = new JSDOM(indexHtml, { url: "http://docs.test/?doc=a.md", runScripts: "outside-only", pretendToBeVisual: true });
  try {
    const { window } = dom;
    window.scrollTo = () => {};
    window.HTMLElement.prototype.scrollIntoView = () => {};
    window.IntersectionObserver = class { observe() {} disconnect() {} };
    window.requestAnimationFrame = (cb) => cb();
    window.fetch = async (endpoint) => {
      const url = new URL(endpoint, window.location.href);
      if (url.pathname === "/api/bootstrap") {
        return { ok: true, status: 200, json: async () => ({ config: { site: {}, topbar: {}, sidebar: {} }, tree: [{ type: "file", path: "a.md", title: "文档 A" }, { type: "file", path: "b.md", title: "文档 B" }], documents: [], defaultPath: "a.md" }) };
      }
      if (url.searchParams.get("path") === "a.md") return { ok: true, status: 200, json: async () => docA };
      if (url.searchParams.get("path") === "b.md") return new Promise((resolve) => { releaseDocB = () => resolve({ ok: true, status: 200, json: async () => docB }); });
      return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
    };
    for (const file of scripts) vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, file), "utf8"), dom.getInternalVMContext(), { filename: pathToFileURL(path.join(ROOT_DIR, file)).href });
    await waitFor(() => window.document.querySelector("#doc-page")?.dataset.title === "文档 A", "A 未加载");

    // #76: 导出独立 HTML 不含重复 .katex-html / .katex-mathml，保留标准 MathML。
    let exportedBlob = null;
    window.URL.createObjectURL = (blob) => { exportedBlob = blob; return "blob:math"; };
    window.URL.revokeObjectURL = () => {};
    window.HTMLAnchorElement.prototype.click = () => {};
    window.document.querySelector('[data-action="export-html"]').click();
    assert.ok(exportedBlob);
    const exportedDom = new JSDOM(await exportedBlob.text());
    try {
      assert.equal(exportedDom.window.document.querySelectorAll(".katex-html").length, 0);
      assert.equal(exportedDom.window.document.querySelectorAll(".katex-mathml").length, 0);
      const maths = exportedDom.window.document.querySelectorAll("math");
      assert.equal(maths.length, 2);
      assert.ok(exportedDom.window.document.querySelector("mfrac"));
      assert.ok(exportedDom.window.document.querySelector("msup"));
      assert.equal(maths[1].getAttribute("display"), "block");
    } finally {
      exportedDom.window.close();
    }

    // #16: 点击章节产生历史条目 -> 切向延迟 B -> 后退回 A -> 释放 B -> 仍留在 A。
    window.document.querySelector('#toc-list [data-heading-id="章节"]').click();
    window.document.querySelector('[data-doc-path="b.md"]').click();
    await delay();
    window.history.replaceState({ docskitScroll: { x: 0, y: 120 } }, "", "/?doc=a.md");
    window.dispatchEvent(new window.PopStateEvent("popstate", { state: window.history.state }));
    await waitFor(() => window.document.querySelector("#doc-page")?.dataset.title === "文档 A", "后退未恢复 A");
    releaseDocB?.();
    await delay(30);
    assert.equal(window.document.querySelector("#doc-page").dataset.title, "文档 A");
    assert.equal(window.location.search, "?doc=a.md");
  } finally {
    dom.window.close();
  }

  // #77: 静态页共享 bootstrap.json 503 时保留有效内嵌正文，恢复后点击重试完成导航初始化。
  const staticPayload = {
    staticBuild: { base: "/", bootstrapUrl: "bootstrap.json" },
    defaultPath: "a.md",
    currentPath: "a.md",
    currentDocument: docA
  };
  const staticHtml = indexHtml.replace(
    "</body>",
    `<script id="docskit-static-data" type="application/json">${JSON.stringify(staticPayload)}</script></body>`
  );
  let failBootstrap = true;
  const staticDom = new JSDOM(staticHtml, { url: "http://docs.test/a.html", runScripts: "outside-only", pretendToBeVisual: true });
  try {
    const { window } = staticDom;
    window.scrollTo = () => {};
    window.IntersectionObserver = class { observe() {} disconnect() {} };
    window.requestAnimationFrame = (cb) => cb();
    window.fetch = async (endpoint) => {
      if (String(endpoint).includes("bootstrap.json")) {
        if (failBootstrap) return { ok: false, status: 503, json: async () => ({ error: "临时故障" }) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            staticBuild: { base: "/", documentUrls: { "a.md": "/a.html" }, routeDocuments: { "/": "a.md", "/a.html": "a.md" } },
            config: { site: { title: "静态站" }, topbar: {}, sidebar: {} },
            tree: [{ type: "file", path: "a.md", title: "文档 A" }],
            documents: [{ path: "a.md", title: "文档 A" }],
            defaultPath: "a.md"
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
    };
    for (const file of scripts) vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, file), "utf8"), staticDom.getInternalVMContext(), { filename: pathToFileURL(path.join(ROOT_DIR, file)).href });
    await waitFor(() => window.document.querySelector('[data-action="retry-bootstrap"]'), "未展示降级重试提示");
    assert.equal(window.document.querySelector("#doc-page").dataset.title, "文档 A");
    assert.equal(window.document.querySelector(".document-error"), null);

    // 恢复后点击重试，侧边栏初始化成功并清除降级横幅。
    failBootstrap = false;
    window.document.querySelector('[data-action="retry-bootstrap"]').click();
    await waitFor(() => window.document.querySelectorAll(".side-nav__link").length === 1, "重试后未初始化侧边栏");
    assert.equal(window.document.getElementById("site-status").hidden, true);
    assert.equal(window.document.querySelector("#doc-page").dataset.title, "文档 A");
  } finally {
    staticDom.window.close();
  }

  // #77 负向校验：URL 与内嵌文档不匹配且 bootstrap 失败时必须展示错误页而非伪装成功。
  const mismatchDom = new JSDOM(staticHtml, { url: "http://docs.test/other.html", runScripts: "outside-only", pretendToBeVisual: true });
  try {
    const { window } = mismatchDom;
    window.scrollTo = () => {};
    window.IntersectionObserver = class { observe() {} disconnect() {} };
    window.requestAnimationFrame = (cb) => cb();
    window.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: "临时故障" }) });
    for (const file of scripts) vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, file), "utf8"), mismatchDom.getInternalVMContext(), { filename: pathToFileURL(path.join(ROOT_DIR, file)).href });
    await waitFor(() => window.document.querySelector(".document-error"), "URL 不匹配时应展示完整错误页");
  } finally {
    mismatchDom.window.close();
  }
});

test("#79: 动态子路径挂载下客户端所有请求、站内导航、搜索、LLM 入口与 API 代理均保留挂载前缀", async () => {
  const server = require("../server");
  const serverConfig = require("../server-config");
  const template = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
  const config = serverConfig.mergeConfig({
    site: {
      url: "https://docs.example/manual/",
      logo: "assets/logo.png"
    }
  });
  const docA = { path: "guide.md", title: "指南", updatedAt: "2026-01-01T00:00:00.000Z", markdownUrl: "/manual/api/markdown?path=guide.md", headings: [], html: '<p>指南正文 <a href="/manual/?doc=api.md" data-doc-path="api.md">接口</a></p>' };
  const docB = { path: "api.md", title: "接口", updatedAt: "2026-01-01T00:00:00.000Z", markdownUrl: "/manual/api/markdown?path=api.md", headings: [], html: "<p>接口正文</p>" };
  const ssrHtml = server.renderPage(template, config, docA, "https://docs.example/manual/?doc=guide.md");
  const dom = new JSDOM(ssrHtml, { url: "https://docs.example/manual/?doc=guide.md", runScripts: "outside-only", pretendToBeVisual: true });
  try {
    const { window } = dom;
    const requestedUrls = [];
    window.scrollTo = () => {};
    window.IntersectionObserver = class { observe() {} disconnect() {} };
    window.requestAnimationFrame = (cb) => cb();
    window.fetch = async (endpoint) => {
      const url = new URL(String(endpoint), window.location.href);
      requestedUrls.push(`${url.pathname}${url.search}`);
      // 模拟只将 /manual/* 映射到 DocsKit 的反向代理：域名根 /api/* 返回 404。
      if (!url.pathname.startsWith("/manual/")) {
        return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
      }
      if (url.pathname === "/manual/api/bootstrap") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            basePath: "/manual/",
            llmsUrl: "/manual/llms.txt",
            llmsFullUrl: "/manual/llms-full.txt",
            config: server.publicConfig(config),
            tree: [
              { type: "file", path: "guide.md", title: "指南" },
              { type: "file", path: "api.md", title: "接口" }
            ],
            documents: [],
            defaultPath: "guide.md"
          })
        };
      }
      if (url.pathname === "/manual/api/document") {
        const target = url.searchParams.get("path") === "api.md" ? docB : docA;
        return { ok: true, status: 200, json: async () => target };
      }
      if (url.pathname === "/manual/api/search") {
        return { ok: true, status: 200, json: async () => ({ results: [{ path: "api.md", title: "接口", snippet: "接口正文" }] }) };
      }
      return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
    };
    const scripts = ["search-core.js", "code-block-core.js", "client-search.js", "client-navigation.js", "document-view.js", "client-reading.js", "client-library.js", "client-llm-tools.js", "client-viewer.js", "client-annotation.js", "client-find.js", "script.js"];
    for (const file of scripts) vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, file), "utf8"), dom.getInternalVMContext(), { filename: pathToFileURL(path.join(ROOT_DIR, file)).href });

    await waitFor(() => window.document.querySelectorAll(".side-nav__link").length === 2, "子路径动态站未能完成初始化");
    assert.equal(window.document.querySelector("#doc-page")?.dataset.title, "指南");
    assert.equal(window.document.querySelector(".document-error"), null);
    assert.equal(requestedUrls.some((u) => !u.startsWith("/manual/")), false);
    assert.equal(window.document.querySelector(".brand").getAttribute("href"), "/manual/");
    assert.equal(window.document.querySelector("#breadcrumb a").getAttribute("href"), "/manual/");
    assert.equal(window.document.querySelector("#brand-logo img").getAttribute("src"), "/manual/api/asset?path=assets%2Flogo.png");
    const llmLinks = Array.from(window.document.querySelectorAll(".llm-tools-item"), (a) => a.getAttribute("href"));
    assert.deepEqual(llmLinks, ["/manual/llms.txt", "/manual/llms-full.txt", "/manual/skills/install.md", "/manual/docskit-doc-writing.zip"]);

    // 站内导航保持 /manual/?doc=...
    window.document.querySelector('.side-nav__link[data-doc-path="api.md"]').click();
    await waitFor(() => window.document.querySelector("#doc-page")?.dataset.title === "接口", "子路径站内导航失败");
    assert.equal(window.location.pathname, "/manual/");
    assert.equal(window.location.search, "?doc=api.md");

    // 动态搜索走 /manual/api/search
    window.document.querySelector('[data-action="open-search"]').click();
    const input = window.document.getElementById("search-input");
    input.value = "接口";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await waitFor(() => window.document.querySelector(".search-result"), "子路径动态搜索未返回结果");
    assert.ok(requestedUrls.some((u) => u.startsWith("/manual/api/search?")));
    assert.equal(window.document.querySelector(".search-result").getAttribute("href"), "/manual/?doc=api.md");

    // API 代理请求走 /manual/api/proxy
    const clientApi = require("../client-api");
    const proxyCalls = [];
    const origFetch = window.fetch;
    window.fetch = async (inputUrl, init) => {
      proxyCalls.push(String(inputUrl));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const apiConfig = clientApi.createConfiguration(
      { spec: { openapi: "3.0.3", info: { title: "Demo", version: "1" }, servers: [{ url: "https://api.remote.test" }], paths: {} }, connectSources: ["https://api.remote.test"] },
      { window, base: "/manual/", proxy: { enabled: true, allow: [] } }
    );
    await apiConfig.customFetch("https://api.remote.test/items");
    assert.equal(proxyCalls[0], "https://docs.example/manual/api/proxy");
    window.fetch = origFetch;
  } finally {
    dom.window.close();
  }
});

test("#80: 静态站部署基路径含中文、空格或部分百分号编码时浏览器前进/后退正确识别页面且不误判未知路径", async () => {
  const staticBuild = require("../static-build");
  const template = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
  const scripts = ["search-core.js", "code-block-core.js", "client-search.js", "client-navigation.js", "document-view.js", "client-reading.js", "client-library.js", "client-llm-tools.js", "client-viewer.js", "client-annotation.js", "client-find.js", "script.js"];

  // 校验 normalizeBase / publicPath 不双重编码且统一序列化
  assert.equal(staticBuild.normalizeBase("/team docs/"), "/team%20docs/");
  assert.equal(staticBuild.normalizeBase("/team%20docs/"), "/team%20docs/");
  assert.equal(staticBuild.normalizeBase("/知识库/"), "/%E7%9F%A5%E8%AF%86%E5%BA%93/");
  assert.equal(staticBuild.normalizeBase("/team%20docs/知识库/"), "/team%20docs/%E7%9F%A5%E8%AF%86%E5%BA%93/");
  assert.equal(staticBuild.publicPath("/知识库/", "指南/介绍.html"), "/%E7%9F%A5%E8%AF%86%E5%BA%93/%E6%8C%87%E5%8D%97/%E4%BB%8B%E7%BB%8D.html");

  for (const rawBase of ["/team docs/", "/知识库/", "/team%20docs/", "/reference/", "/", "/team%20docs/知识库/"]) {
    const normalizedBase = staticBuild.normalizeBase(rawBase);
    const docA = { path: "README.md", title: "文档 A", updatedAt: "2026-01-01", headings: [], html: "<p>A 内容</p>" };
    const docB = { path: "指南/接口.md", title: "文档 B", updatedAt: "2026-01-01", headings: [], html: "<p>B 内容</p>" };
    const urlA = staticBuild.publicPath(normalizedBase, "README.html");
    const urlB = staticBuild.publicPath(normalizedBase, "指南/接口.html");
    const routeDocuments = {
      [staticBuild.publicPath(normalizedBase, "")]: "README.md",
      [staticBuild.publicPath(normalizedBase, "index.html")]: "README.md",
      [urlA]: "README.md",
      [urlB]: "指南/接口.md"
    };
    const staticBuildPayload = {
      base: normalizedBase,
      documentUrls: { "README.md": urlA, "指南/接口.md": urlB },
      routeDocuments
    };
    const pageHtml = template.replace(
      /<script\s+src="script\.js"[^>]*><\/script>/i,
      `<script id="docskit-static-data" type="application/json">${JSON.stringify({
        staticBuild: { base: normalizedBase, bootstrapUrl: "bootstrap.json" },
        defaultPath: "README.md",
        currentPath: "README.md",
        currentDocument: docA
      })}</script><script src="script.js" defer></script>`
    );

    const dom = new JSDOM(pageHtml, { url: `http://docs.test${normalizedBase}`, runScripts: "outside-only", pretendToBeVisual: true });
    try {
      const { window } = dom;
      window.scrollTo = () => {};
      window.IntersectionObserver = class { observe() {} disconnect() {} };
      window.requestAnimationFrame = (cb) => cb();
      window.fetch = async (endpoint) => {
        const pathname = new URL(String(endpoint), window.location.href).pathname;
        if (pathname === `${normalizedBase}bootstrap.json`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              staticBuild: staticBuildPayload,
              config: { site: { title: "静态站" }, topbar: {}, sidebar: {} },
              tree: [
                { type: "file", path: "README.md", title: "文档 A" },
                { type: "file", path: "指南/接口.md", title: "文档 B" }
              ],
              documents: [],
              defaultPath: "README.md"
            })
          };
        }
        if (pathname === staticBuild.publicPath(normalizedBase, "data/documents/指南/接口.md.json")) {
          return { ok: true, status: 200, json: async () => docB };
        }
        if (pathname === staticBuild.publicPath(normalizedBase, "data/documents/README.md.json")) {
          return { ok: true, status: 200, json: async () => docA };
        }
        return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
      };

      for (const file of scripts) vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, file), "utf8"), dom.getInternalVMContext(), { filename: pathToFileURL(path.join(ROOT_DIR, file)).href });

      await waitFor(() => window.document.querySelectorAll(".side-nav__link").length === 2, `base=${rawBase} 初始化失败`);
      assert.equal(window.document.querySelector("#doc-page").dataset.title, "文档 A");

      // A -> B
      window.document.querySelector('.side-nav__link[data-doc-path="指南/接口.md"]').click();
      await waitFor(() => window.document.querySelector("#doc-page")?.dataset.title === "文档 B", `base=${rawBase} 跳转 B 失败`);
      assert.equal(window.location.pathname, urlB);

      // 后退到 A（地址栏为 URL 编码后的基路径）
      window.history.replaceState({}, "", normalizedBase);
      window.dispatchEvent(new window.PopStateEvent("popstate", { state: {} }));
      await waitFor(() => window.document.querySelector("#doc-page")?.dataset.title === "文档 A", `base=${rawBase} 后退到 A 失败`);
      assert.equal(window.document.querySelector(".empty-document"), null);
      assert.equal(window.document.querySelector('.side-nav__link.is-active').dataset.docPath, "README.md");

      // 前进到 B
      window.history.replaceState({}, "", urlB);
      window.dispatchEvent(new window.PopStateEvent("popstate", { state: {} }));
      await waitFor(() => window.document.querySelector("#doc-page")?.dataset.title === "文档 B", `base=${rawBase} 前进到 B 失败`);
      assert.equal(window.document.querySelector('.side-nav__link.is-active').dataset.docPath, "指南/接口.md");

      // 未知路径不能误判为合法文档
      window.history.replaceState({}, "", `${normalizedBase}not-a-real-doc.html`);
      window.dispatchEvent(new window.PopStateEvent("popstate", { state: {} }));
      await waitFor(() => window.document.querySelector(".empty-document"), `base=${rawBase} 未知路径不应伪装为合法文档`);
    } finally {
      dom.window.close();
    }
  }
});
