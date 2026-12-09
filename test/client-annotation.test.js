"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "..", "client-annotation.js"), "utf8");
const STORAGE_KEY = "docs-annotations";
const DOCUMENT_PATH = "guide/intro.md";
const DEFAULT_HTML = '<h2 id="intro">介绍</h2><p id="p1">第一段包含可用于批注的文本内容。</p><p id="p2">第二段提供额外的上下文信息，方便定位。</p>';

function mount(html = DEFAULT_HTML) {
  const dom = new JSDOM(`<!doctype html><html><body><article id="article"><div class="markdown-body">${html}</div></article><div id="page-actions"></div></body></html>`, {
    url: "https://docs.test/guide/intro.md",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  dom.window.iconSvg = (name, className) => `<svg class="${className || ""}" data-icon="${name}" aria-hidden="true"></svg>`;
  dom.window.eval(source);
  mountDocument(dom.window);
  return dom;
}

function mountDocument(window, pathName = DOCUMENT_PATH) {
  window.DocsKitAnnotation.enhance(window.document.getElementById("article"), pathName);
}

// 在元素内按纯文本偏移找到对应的文本节点和局部偏移，兼容高亮拆分后的结构。
function pointAt(window, element, offset) {
  const walker = window.document.createTreeWalker(element, 4);
  let total = 0;
  let node = walker.nextNode();
  while (node) {
    const length = node.nodeValue.length;
    if (offset >= total && offset <= total + length) return { node, offset: offset - total };
    total += length;
    node = walker.nextNode();
  }
  return null;
}

function applySelection(window, startPoint, endPoint) {
  assert.ok(startPoint && endPoint, "选区不在目标文本范围内");
  const range = window.document.createRange();
  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  window.document.dispatchEvent(new window.Event("selectionchange"));
  return range;
}

function selectText(window, selector, start, end) {
  const element = window.document.querySelector(selector);
  return applySelection(window, pointAt(window, element, start), pointAt(window, element, end));
}

function selectAcross(window, startSelector, start, endSelector, end) {
  return applySelection(
    window,
    pointAt(window, window.document.querySelector(startSelector), start),
    pointAt(window, window.document.querySelector(endSelector), end)
  );
}

function toolbarOf(window) { return window.document.querySelector(".annotation-toolbar"); }
function editorOf(window) { return window.document.querySelector(".annotation-editor"); }
function panelOf(window) { return window.document.querySelector(".annotation-panel"); }

function inputNote(window, note) {
  const input = editorOf(window).querySelector("textarea");
  input.value = note;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function addNote(window, start, end, note, selector = "#p1") {
  selectText(window, selector, start, end);
  toolbarOf(window).querySelector('[aria-label="添加批注"]').click();
  inputNote(window, note);
  editorOf(window).querySelector('[aria-label="保存批注"]').click();
}

function click(window, element) {
  element.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
}

function storedItems(window) {
  const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{"items":[]}');
  return Array.isArray(parsed) ? parsed : parsed.items || [];
}

function openPanel(window) {
  const actions = window.document.getElementById("page-actions");
  actions.replaceChildren();
  window.DocsKitAnnotation.renderActions(actions, DOCUMENT_PATH);
  click(window, actions.querySelector('[data-action="open-annotations"]'));
  return panelOf(window);
}

test("选中正文后可以添加批注并立即高亮", () => {
  const dom = mount();
  try {
    const { window } = dom;
    assert.equal(toolbarOf(window).hidden, true);
    assert.equal(editorOf(window).hidden, true);
    addNote(window, 0, 5, "这里需要补充示例");
    const items = storedItems(window);
    assert.equal(items.length, 1);
    assert.equal(items[0].path, DOCUMENT_PATH);
    assert.equal(items[0].quote, "第一段包含");
    assert.equal(items[0].note, "这里需要补充示例");
    const mark = window.document.querySelector(".annotation-highlight");
    assert.equal(mark.textContent, "第一段包含");
    assert.equal(mark.getAttribute("role"), "button");
    assert.equal(mark.tabIndex, 0);
    assert.equal(toolbarOf(window).hidden, true);
    assert.equal(editorOf(window).hidden, true);
  } finally { dom.window.close(); }
});

test("点击高亮可以查看、编辑和删除批注", () => {
  const dom = mount();
  try {
    const { window } = dom;
    addNote(window, 0, 5, "初始笔记");
    click(window, window.document.querySelector(".annotation-highlight"));
    const editor = editorOf(window);
    assert.equal(editor.hidden, false);
    assert.equal(editor.querySelector("textarea").value, "初始笔记");
    inputNote(window, "更新后的笔记");
    editor.querySelector('[aria-label="保存批注"]').click();
    assert.equal(storedItems(window)[0].note, "更新后的笔记");
    click(window, window.document.querySelector(".annotation-highlight"));
    editorOf(window).querySelector('[aria-label="删除批注"]').click();
    assert.equal(storedItems(window).length, 0);
    assert.equal(window.document.querySelector(".annotation-highlight"), null);
    assert.equal(editorOf(window).hidden, true);
  } finally { dom.window.close(); }
});

test("重新渲染文档后恢复高亮，原文变化时在面板标记失效", () => {
  const dom = mount();
  try {
    const { window } = dom;
    addNote(window, 0, 5, "跨渲染保留");
    const article = window.document.getElementById("article");
    article.innerHTML = `<div class="markdown-body">${DEFAULT_HTML}</div>`;
    mountDocument(window);
    assert.equal(window.document.querySelectorAll(".annotation-highlight").length, 1);
    assert.equal(window.document.querySelector(".annotation-highlight").textContent, "第一段包含");
    // 文档更新后原文已消失，批注仍保留在面板中并明确标记失效。
    article.innerHTML = '<div class="markdown-body"><p id="p1">完全不同的正文内容。</p></div>';
    mountDocument(window);
    assert.equal(window.document.querySelector(".annotation-highlight"), null);
    const panel = openPanel(window);
    assert.equal(panel.hidden, false);
    assert.match(panel.textContent, /原文已变更/);
    assert.equal(storedItems(window).length, 1);
  } finally { dom.window.close(); }
});

test("批注按文档隔离，切换文档不会串页", () => {
  const dom = mount();
  try {
    const { window } = dom;
    addNote(window, 0, 5, "只属于当前文档");
    const article = window.document.getElementById("article");
    mountDocument(window, "guide/other.md");
    assert.equal(window.document.querySelector(".annotation-highlight"), null);
    const actions = window.document.getElementById("page-actions");
    window.DocsKitAnnotation.renderActions(actions, "guide/other.md");
    const otherButton = actions.querySelector('[data-action="open-annotations"]');
    assert.equal(otherButton.querySelector(".annotation-count"), null);
    mountDocument(window);
    assert.equal(window.document.querySelectorAll(".annotation-highlight").length, 1);
  } finally { dom.window.close(); }
});

test("批注面板列出数量、支持定位和删除", () => {
  const dom = mount();
  try {
    const { window } = dom;
    addNote(window, 0, 5, "第一条笔记");
    addNote(window, 8, 12, "第二条笔记");
    const panel = openPanel(window);
    assert.equal(panel.hidden, false);
    assert.equal(panel.querySelectorAll(".annotation-item").length, 2);
    assert.equal(window.document.querySelectorAll(".annotation-highlight").length, 2);
    const target = window.document.querySelector(".annotation-highlight");
    let scrolled = 0;
    target.scrollIntoView = () => { scrolled += 1; };
    click(window, panel.querySelector(".annotation-item__main"));
    assert.ok(scrolled >= 1);
    assert.equal(target.classList.contains("is-current"), true);
    click(window, panel.querySelector(".annotation-item__delete"));
    assert.equal(storedItems(window).length, 1);
    assert.equal(panel.querySelectorAll(".annotation-item").length, 1);
    assert.equal(window.document.querySelectorAll(".annotation-highlight").length, 1);
  } finally { dom.window.close(); }
});

test("代码块等交互区域不提供批注，空白选区不显示工具条", () => {
  const dom = mount('<p id="p1">正文 内容。</p><pre class="markdown-code__pre"><code id="code">const a = 1;</code></pre>');
  try {
    const { window } = dom;
    selectText(window, "#code", 0, 5);
    assert.equal(toolbarOf(window).hidden, true);
    selectText(window, "#p1", 2, 3);
    assert.equal(toolbarOf(window).hidden, true);
    selectText(window, "#p1", 0, 2);
    assert.equal(toolbarOf(window).hidden, false);
  } finally { dom.window.close(); }
});

test("批注内容按纯文本渲染，不执行注入标签", () => {
  const dom = mount();
  try {
    const { window } = dom;
    addNote(window, 0, 5, '<img src=x onerror="window.__xss=1">');
    assert.equal(editorOf(window).querySelector("textarea").value, '<img src=x onerror="window.__xss=1">');
    const panel = openPanel(window);
    assert.equal(panel.innerHTML.includes("<img"), false);
    assert.match(panel.textContent, /<img src=x/);
    click(window, window.document.querySelector(".annotation-highlight"));
    assert.equal(editorOf(window).innerHTML.includes("<img"), false);
  } finally { dom.window.close(); }
});

test("本地数据损坏时不影响使用，写入失败时本页仍保留批注", () => {
  const dom = mount();
  try {
    const { window } = dom;
    window.localStorage.setItem(STORAGE_KEY, "{broken");
    mountDocument(window);
    addNote(window, 0, 5, "损坏后仍可批注");
    assert.equal(window.document.querySelectorAll(".annotation-highlight").length, 1);
    // 模拟隐私模式：读取为空且写入抛错，当前页面内仍能添加和查看。
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: { getItem: () => null, setItem: () => { throw new Error("denied"); }, removeItem: () => {} }
    });
    mountDocument(window);
    addNote(window, 0, 5, "仅本页有效");
    assert.equal(window.document.querySelectorAll(".annotation-highlight").length, 1);
    assert.equal(editorOf(window).hidden, true);
  } finally { dom.window.close(); }
});

test("每篇文档的批注数量有上限，超出时不写入", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const limit = window.DocsKitAnnotation.MAX_ANNOTATIONS_PER_DOCUMENT;
    const items = Array.from({ length: limit }, (_, index) => ({
      id: `annotation-${index}`,
      path: DOCUMENT_PATH,
      quote: "第一段包含",
      prefix: "",
      suffix: "",
      start: 0,
      end: 5,
      note: `笔记 ${index}`,
      createdAt: Date.now()
    }));
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, items }));
    const result = window.DocsKitAnnotation.addAnnotation({
      path: DOCUMENT_PATH,
      quote: "第二段",
      prefix: "",
      suffix: "",
      start: 20,
      end: 23,
      note: "超出上限"
    });
    assert.equal(result, null);
    assert.equal(storedItems(window).length, limit);
  } finally { dom.window.close(); }
});

test("键盘可以打开并保存批注，Esc 和取消不会写入", () => {
  const dom = mount();
  try {
    const { window } = dom;
    addNote(window, 0, 5, "原笔记");
    const mark = window.document.querySelector(".annotation-highlight");
    mark.focus();
    mark.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.equal(editorOf(window).hidden, false);
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(editorOf(window).hidden, true);
    // 空格键同样可以打开高亮。
    mark.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
    assert.equal(editorOf(window).hidden, false);
    const input = editorOf(window).querySelector("textarea");
    input.value = "键盘保存的笔记";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    assert.equal(editorOf(window).hidden, true);
    assert.equal(storedItems(window)[0].note, "键盘保存的笔记");
    // 取消编辑不会修改已保存的笔记。
    click(window, window.document.querySelector(".annotation-highlight"));
    inputNote(window, "不应保存");
    click(window, editorOf(window).querySelector('[aria-label="取消批注"]'));
    assert.equal(editorOf(window).hidden, true);
    assert.equal(storedItems(window)[0].note, "键盘保存的笔记");
  } finally { dom.window.close(); }
});

test("空内容不能保存，编辑器外部点击和面板 Esc 可以关闭", () => {
  const dom = mount();
  try {
    const { window } = dom;
    selectText(window, "#p1", 0, 5);
    click(window, toolbarOf(window).querySelector('[aria-label="添加批注"]'));
    const editor = editorOf(window);
    const save = editor.querySelector('[aria-label="保存批注"]');
    assert.equal(save.disabled, true);
    inputNote(window, "临时内容");
    assert.equal(save.disabled, false);
    inputNote(window, "   ");
    assert.equal(save.disabled, true);
    // 点击编辑器之外关闭，不产生批注。
    window.document.body.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
    assert.equal(editor.hidden, true);
    assert.equal(storedItems(window).length, 0);
    // 面板支持外部点击和 Esc 关闭。
    const panel = openPanel(window);
    window.document.body.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    assert.equal(panel.hidden, true);
    click(window, window.document.querySelector('#page-actions [data-action="open-annotations"]'));
    assert.equal(panel.hidden, false);
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(panel.hidden, true);
  } finally { dom.window.close(); }
});

test("文档变化后按上下文重新定位批注，轻微修改仍能恢复", () => {
  const dom = mount();
  try {
    const { window } = dom;
    addNote(window, 0, 5, "上下文定位");
    const article = window.document.getElementById("article");
    // 在原文前加入包含相同引文的干扰段落，必须依据后文上下文选择正确位置。
    article.innerHTML = '<div class="markdown-body"><p id="decoy">第一段包含无关内容。</p><p id="p1">第一段包含可用于批注的文本内容。</p><p id="p2">第二段提供额外的上下文信息，方便定位。</p></div>';
    mountDocument(window);
    assert.ok(window.document.querySelector(".annotation-highlight")?.closest("#p1"));
    // 引文后文被轻微修改时，按上下文前缀部分匹配仍能定位。
    article.innerHTML = '<div class="markdown-body"><p id="decoy">第一段包含无关内容。</p><p id="p1">第一段包含可用于批注的新文本内容。</p></div>';
    mountDocument(window);
    assert.ok(window.document.querySelector(".annotation-highlight")?.closest("#p1"));
  } finally { dom.window.close(); }
});

test("跨段落批注生成同组高亮，清理后正文完整恢复", () => {
  const dom = mount();
  try {
    const { window } = dom;
    selectAcross(window, "#p1", 0, "#p2", 4);
    click(window, toolbarOf(window).querySelector('[aria-label="添加批注"]'));
    inputNote(window, "跨段落批注");
    click(window, editorOf(window).querySelector('[aria-label="保存批注"]'));
    const marks = window.document.querySelectorAll(".annotation-highlight");
    assert.ok(marks.length >= 2);
    const annotationId = marks[0].dataset.annotationId;
    assert.ok(Array.from(marks).every((mark) => mark.dataset.annotationId === annotationId));
    const body = window.document.querySelector(".markdown-body");
    const before = body.textContent;
    window.DocsKitAnnotation.teardown();
    assert.equal(window.document.querySelector(".annotation-highlight"), null);
    assert.equal(body.textContent, before);
  } finally { dom.window.close(); }
});

test("达到上限时编辑器提示且不覆盖已有批注", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const limit = window.DocsKitAnnotation.MAX_ANNOTATIONS_PER_DOCUMENT;
    // 已有记录全部无法定位，正文仍可正常选取新文字。
    const items = Array.from({ length: limit }, (_, index) => ({
      id: `limit-${index}`,
      path: DOCUMENT_PATH,
      quote: "正文中不存在的锚点文本",
      prefix: "",
      suffix: "",
      start: 1000 + index,
      end: 1010 + index,
      note: `笔记 ${index}`,
      createdAt: Date.now()
    }));
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, items }));
    mountDocument(window);
    selectText(window, "#p1", 0, 5);
    click(window, toolbarOf(window).querySelector('[aria-label="添加批注"]'));
    inputNote(window, "第 201 条");
    click(window, editorOf(window).querySelector('[aria-label="保存批注"]'));
    assert.equal(editorOf(window).hidden, false);
    assert.match(editorOf(window).querySelector(".annotation-editor__error").textContent, /最多/);
    assert.equal(storedItems(window).length, limit);
  } finally { dom.window.close(); }
});

test("批注 API 对非法输入和不存在记录返回明确的失败结果", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const api = window.DocsKitAnnotation;
    assert.equal(api.addAnnotation(null), null);
    assert.equal(api.addAnnotation({ path: DOCUMENT_PATH, quote: "   ", note: "笔记", start: 0, end: 1 }), null);
    assert.equal(api.addAnnotation({ path: DOCUMENT_PATH, quote: "文本", note: "   ", start: 0, end: 1 }), null);
    assert.equal(api.addAnnotation({ path: DOCUMENT_PATH, quote: "文本", note: "笔记", start: -1, end: 1 }), null);
    assert.equal(api.updateAnnotation("missing", "笔记"), null);
    assert.equal(api.updateAnnotation("", "笔记"), null);
    assert.equal(api.removeAnnotation("missing"), false);
    assert.equal(api.removeAnnotation(""), false);
    assert.equal(api.renderActions(null, DOCUMENT_PATH), undefined);
  } finally { dom.window.close(); }
});
