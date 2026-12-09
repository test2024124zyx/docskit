"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(path.join(__dirname, "..", "client-viewer.js"), "utf8");

function mount() {
  const dom = new JSDOM(`<!doctype html><html><body><article id="article"><div class="markdown-body">
    <div class="code-block markdown-code"><div class="code-header"><span>示例</span><button class="copy-button" type="button">复制</button></div><pre class="markdown-code__pre"><code class="markdown-code__content"><span class="markdown-code__line">const a = 1;</span></code></pre></div>
    <img src="https://docs.test/a.png" alt="图 A" />
    <img src="https://docs.test/b.png" alt="图 B" />
    <figure class="markdown-media"><video class="markdown-media__player" src="https://docs.test/v.mp4"></video></figure>
    <div class="markdown-diagram is-rendered"><div class="markdown-mermaid__source"><svg viewBox="0 0 10 10"><rect width="10" height="10"></rect></svg></div></div>
  </div></article></body></html>`, { url: "https://docs.test/", runScripts: "outside-only" });
  dom.window.eval(source);
  return dom;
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
    overlay.querySelector(".media-lightbox__close").click();
    assert.equal(overlay.hidden, true);
  } finally { dom.window.close(); }
});

test("图片支持灯箱和前后切换", () => {
  const dom = mount();
  try {
    const { window } = dom;
    window.DocsKitViewer.enhance(window.document.getElementById("article"));
    const images = window.document.querySelectorAll(".markdown-body img");
    images[0].dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    const overlay = window.document.querySelector(".media-lightbox");
    assert.equal(overlay.hidden, false);
    assert.match(overlay.querySelector("img").src, /a\.png$/);
    assert.equal(overlay.querySelector(".media-lightbox__counter").textContent, "1 / 2");
    overlay.querySelector(".media-lightbox__nav--next").click();
    assert.match(overlay.querySelector("img").src, /b\.png$/);
    assert.equal(overlay.querySelector(".media-lightbox__counter").textContent, "2 / 2");
    overlay.querySelector(".media-lightbox__close").click();
    assert.equal(overlay.hidden, true);
  } finally { dom.window.close(); }
});

test("图片查看器支持缩放、重置与键盘操作", () => {
  const dom = mount();
  try {
    const { window } = dom;
    window.DocsKitViewer.enhance(window.document.getElementById("article"));
    window.document.querySelector(".markdown-body img").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    const overlay = window.document.querySelector(".media-lightbox");
    const canvas = overlay.querySelector(".media-lightbox__canvas");
    overlay.querySelector('[aria-label="放大"]').click();
    assert.match(canvas.style.transform, /scale\(1\.25\)/);
    assert.equal(overlay.querySelector(".media-lightbox__zoom-value").textContent, "125%");
    overlay.querySelector('[aria-label="放大"]').click();
    assert.match(canvas.style.transform, /scale\(1\.5\)/);
    overlay.querySelector('[aria-label="重置缩放"]').click();
    assert.match(canvas.style.transform, /scale\(1\)$/);
    assert.equal(overlay.querySelector(".media-lightbox__zoom-value").textContent, "100%");
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "+", bubbles: true }));
    assert.match(canvas.style.transform, /scale\(1\.25\)/);
  } finally { dom.window.close(); }
});

test("视频保留原生控件，Mermaid 图表可预览和下载", () => {
  const dom = mount();
  try {
    const { window } = dom;
    window.URL.createObjectURL = () => "blob:diagram";
    window.URL.revokeObjectURL = () => {};
    const article = window.document.getElementById("article");
    window.DocsKitViewer.enhance(article);
    // 视频依赖浏览器原生 controls 的全屏能力，不额外注入按钮。
    assert.equal(article.querySelector(".media-expand-button"), null);
    window.document.querySelector(".markdown-diagram svg").dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    const overlay = window.document.querySelector(".media-lightbox");
    assert.equal(overlay.hidden, false);
    assert.ok(overlay.querySelector(".media-lightbox__canvas svg"));
    assert.equal(overlay.querySelector(".media-lightbox__download").hidden, false);
    assert.match(overlay.querySelector(".media-lightbox__download").href, /^blob:/);
  } finally { dom.window.close(); }
});
