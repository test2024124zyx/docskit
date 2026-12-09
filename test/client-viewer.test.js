"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "..", "client-viewer.js"), "utf8");

// 构造接近真实文档的片段，并注入图标渲染桩，验证顶部工具条使用项目图标系统。
function mount() {
  const dom = new JSDOM(`<!doctype html><html><body><article id="article"><div class="markdown-body">
    <div class="code-block markdown-code"><div class="code-header"><span>示例</span><button class="copy-button" type="button">复制</button></div><pre class="markdown-code__pre"><code class="markdown-code__content"><span class="markdown-code__line">const a = 1;</span></code></pre></div>
    <img src="https://docs.test/a.png" alt="图 A" />
    <img src="https://docs.test/b.png" alt="图 B" />
    <figure class="markdown-media"><video class="markdown-media__player" src="https://docs.test/v.mp4"></video></figure>
    <div class="code-block markdown-code markdown-diagram" data-language="mermaid"><div class="code-header"><span>mermaid</span></div><div class="markdown-mermaid__source"><svg viewBox="0 0 10 10"><rect width="10" height="10"></rect></svg></div><pre class="markdown-mermaid__fallback"><code>graph TD</code></pre></div>
  </div></article></body></html>`, { url: "https://docs.test/", runScripts: "outside-only" });
  dom.window.iconSvg = (name, className) => `<svg class="${className || ""}" data-icon="${name}" aria-hidden="true"></svg>`;
  dom.window.eval(source);
  return dom;
}

function openImage(window) {
  window.DocsKitViewer.enhance(window.document.getElementById("article"));
  window.document.querySelector(".markdown-body img").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  return window.document.querySelector(".media-lightbox");
}

function canvasOf(overlay) {
  return overlay.querySelector(".media-lightbox__canvas");
}

test("代码块支持折叠和全屏预览", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const article = window.document.getElementById("article");
    window.DocsKitViewer.enhance(article);
    const block = article.querySelector(".code-block");
    const actions = block.querySelector(".code-viewer-actions");
    assert.ok(actions);
    const collapse = actions.querySelector('[data-action="code-collapse"]');
    collapse.click();
    assert.equal(block.classList.contains("is-collapsed"), true);
    assert.equal(collapse.getAttribute("aria-expanded"), "false");
    collapse.click();
    assert.equal(block.classList.contains("is-collapsed"), false);
    actions.querySelector('[data-action="code-fullscreen"]').click();
    const overlay = window.document.querySelector(".media-lightbox");
    assert.equal(overlay.hidden, false);
    assert.ok(overlay.querySelector(".media-lightbox__stage--code .markdown-code__pre"));
    // 代码全屏不提供图片专属的缩放、旋转和下载入口。
    assert.equal(overlay.querySelector(".media-lightbox__zoom").hidden, true);
    assert.equal(overlay.querySelector(".media-lightbox__rotate").hidden, true);
    assert.equal(overlay.querySelector(".media-lightbox__download").hidden, true);
    assert.equal(overlay.querySelector(".media-lightbox__counter").hidden, true);
    overlay.querySelector(".media-lightbox__close").click();
    assert.equal(overlay.hidden, true);
    assert.equal(window.document.body.classList.contains("is-lightbox-open"), false);
  } finally { dom.window.close(); }
});

test("图片查看器为沉浸式全屏，不渲染白色面板和快捷键说明", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const overlay = openImage(window);
    assert.equal(overlay.hidden, false);
    assert.equal(overlay.getAttribute("role"), "dialog");
    assert.equal(overlay.getAttribute("aria-modal"), "true");
    assert.equal(overlay.getAttribute("aria-label"), "图 A");
    // 旧的白色弹窗面板和底部快捷键提示必须消失。
    assert.equal(overlay.querySelector(".media-lightbox__panel"), null);
    assert.equal(overlay.querySelector(".media-lightbox__hint"), null);
    // 顶部工具条以图标按钮呈现操作。
    const toolbar = overlay.querySelector(".media-lightbox__toolbar");
    assert.ok(toolbar);
    assert.ok(toolbar.querySelector('[aria-label="放大"] [data-icon="zoom-in"]'));
    assert.ok(toolbar.querySelector('[aria-label="缩小"] [data-icon="zoom-out"]'));
    assert.ok(toolbar.querySelector('[aria-label="顺时针旋转"] [data-icon="rotate-cw"]'));
    assert.ok(toolbar.querySelector('[aria-label="逆时针旋转"] [data-icon="rotate-ccw"]'));
    assert.ok(toolbar.querySelector('[aria-label="下载原图"] [data-icon="download"]'));
    assert.ok(toolbar.querySelector('[aria-label="关闭预览"] [data-icon="x"]'));
    assert.equal(overlay.querySelector(".media-lightbox__counter").textContent, "1 / 2");
    // 查看器打开期间锁定背景滚动。
    assert.equal(window.document.body.classList.contains("is-lightbox-open"), true);
  } finally { dom.window.close(); }
});

test("图片支持前后切换，点击图片不关闭而空白处关闭", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const overlay = openImage(window);
    overlay.querySelector(".media-lightbox__nav--next").click();
    assert.match(overlay.querySelector("img").getAttribute("src"), /b\.png$/);
    assert.equal(overlay.querySelector(".media-lightbox__counter").textContent, "2 / 2");
    overlay.querySelector(".media-lightbox__nav--prev").click();
    assert.match(overlay.querySelector("img").getAttribute("src"), /a\.png$/);
    // 点击图片本身不应关闭查看器。
    canvasOf(overlay).dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    assert.equal(overlay.hidden, false);
    // 点击图片之外的空白区域关闭。
    overlay.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    assert.equal(overlay.hidden, true);
    assert.equal(window.document.body.classList.contains("is-lightbox-open"), false);
  } finally { dom.window.close(); }
});

test("图片支持缩放、旋转、拖动与视图重置", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const overlay = openImage(window);
    const canvas = canvasOf(overlay);
    overlay.querySelector('[aria-label="放大"]').click();
    assert.match(canvas.style.transform, /scale\(1\.25\)/);
    assert.equal(overlay.querySelector(".media-lightbox__zoom-value").textContent, "125%");
    // 顺时针按钮每次旋转 90°，非直角方向切换宽高约束类。
    overlay.querySelector('[aria-label="顺时针旋转"]').click();
    assert.match(canvas.style.transform, /rotate\(90deg\)/);
    assert.equal(canvas.classList.contains("is-quarter-turn"), true);
    overlay.querySelector('[aria-label="顺时针旋转"]').click();
    assert.match(canvas.style.transform, /rotate\(180deg\)/);
    assert.equal(canvas.classList.contains("is-quarter-turn"), false);
    overlay.querySelector('[aria-label="逆时针旋转"]').click();
    assert.match(canvas.style.transform, /rotate\(90deg\)/);
    // 重置视图同时恢复缩放与旋转。
    overlay.querySelector('[aria-label="重置视图"]').click();
    assert.match(canvas.style.transform, /rotate\(0deg\)/);
    assert.match(canvas.style.transform, /scale\(1\)$/);
    assert.equal(overlay.querySelector(".media-lightbox__zoom-value").textContent, "100%");
    // 滚轮缩放与双击放大。
    canvas.dispatchEvent(new window.WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100 }));
    assert.match(canvas.style.transform, /scale\(1\.25\)/);
    // 双击在 1x 与 2x 之间切换。
    overlay.querySelector('[aria-label="重置视图"]').click();
    canvas.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    assert.match(canvas.style.transform, /scale\(2\)$/);
    canvas.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    assert.match(canvas.style.transform, /scale\(1\)$/);
    // 放大后按住拖动查看局部。
    overlay.querySelector('[aria-label="放大"]').click();
    canvas.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 100 }));
    overlay.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, clientX: 140, clientY: 130 }));
    assert.match(canvas.style.transform, /translate\(40px, 30px\)/);
    assert.equal(canvas.classList.contains("is-dragging"), true);
    overlay.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true }));
    assert.equal(canvas.classList.contains("is-dragging"), false);
  } finally { dom.window.close(); }
});

test("查看器支持键盘操作、焦点循环与焦点归还", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const overlay = openImage(window);
    const closeButton = overlay.querySelector(".media-lightbox__close");
    // 打开后焦点落在关闭按钮。
    assert.equal(window.document.activeElement, closeButton);
    // Tab 在查看器内部循环，不会把焦点带到背后的文档。
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    assert.equal(window.document.activeElement, overlay.querySelector(".media-lightbox__nav--prev"));
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    assert.equal(window.document.activeElement, closeButton);
    // 方向键切换图片。
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    assert.match(overlay.querySelector("img").getAttribute("src"), /b\.png$/);
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    assert.match(overlay.querySelector("img").getAttribute("src"), /a\.png$/);
    // 键盘缩放。
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "+", bubbles: true }));
    assert.match(canvasOf(overlay).style.transform, /scale\(1\.25\)/);
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "0", bubbles: true }));
    assert.match(canvasOf(overlay).style.transform, /scale\(1\)$/);
    // Esc 关闭后焦点回到触发图片。
    const trigger = window.document.querySelector(".markdown-body img");
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(overlay.hidden, true);
    assert.equal(window.document.activeElement, trigger);
  } finally { dom.window.close(); }
});

test("Mermaid 图表可预览、旋转和下载", () => {
  const dom = mount();
  try {
    const { window } = dom;
    window.URL.createObjectURL = () => "blob:diagram";
    window.URL.revokeObjectURL = () => {};
    const article = window.document.getElementById("article");
    window.DocsKitViewer.enhance(article);
    const diagram = article.querySelector(".markdown-diagram");
    // 真实图表在代码块头部有全屏和折叠图标，点击这些控件不能误开图表预览。
    const collapse = diagram.querySelector('[data-action="code-collapse"]');
    assert.ok(collapse);
    collapse.click();
    assert.equal(window.document.querySelector(".media-lightbox"), null);
    diagram.querySelector(".markdown-mermaid__source svg").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    const overlay = window.document.querySelector(".media-lightbox");
    assert.equal(overlay.hidden, false);
    assert.equal(overlay.getAttribute("aria-label"), "图表预览");
    const chart = overlay.querySelector(".media-lightbox__canvas svg");
    assert.ok(chart);
    // 必须是图表 SVG 而不是头部图标。
    assert.equal(chart.getAttribute("viewBox"), "0 0 10 10");
    // 克隆后必须有明确的布局尺寸，否则全屏查看器里会塌缩成空白。
    assert.ok(Number(chart.getAttribute("width")) > 0);
    assert.ok(Number(chart.getAttribute("height")) > 0);
    assert.equal(chart.style.maxWidth, "");
    assert.equal(overlay.querySelector(".media-lightbox__counter").hidden, true);
    const download = overlay.querySelector(".media-lightbox__download");
    assert.equal(download.hidden, false);
    assert.equal(download.getAttribute("aria-label"), "下载图表");
    assert.match(download.href, /^blob:/);
    assert.equal(overlay.querySelector(".media-lightbox__rotate").hidden, false);
    overlay.querySelector('[aria-label="顺时针旋转"]').click();
    assert.match(canvasOf(overlay).style.transform, /rotate\(90deg\)/);
  } finally { dom.window.close(); }
});

test("视频保留原生控件，不注入自定义按钮", () => {
  const dom = mount();
  try {
    const { window } = dom;
    const article = window.document.getElementById("article");
    window.DocsKitViewer.enhance(article);
    // 视频依赖浏览器原生 controls 的全屏能力，不额外注入按钮。
    assert.equal(article.querySelector(".media-expand-button"), null);
    assert.equal(article.querySelector("figure.markdown-media button"), null);
  } finally { dom.window.close(); }
});
