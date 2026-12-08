"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const codeBlock = require("../code-block-core");

function parse(html) {
  return new JSDOM(html).window.document;
}

test("行包装在跨行嵌套标签和空行中保持行数与标签平衡", () => {
  for (const source of [
    '<span class="hljs-comment">/* first\n\nlast */</span>',
    '<span class="outer">a<span class="inner">b\nc</span>d\ne</span>',
    "plain\n\ntext\n",
    ""
  ]) {
    const wrapped = codeBlock.wrapHighlightedCode(source);
    const document = parse(`<code>${wrapped}</code>`);
    const lines = Array.from(document.querySelectorAll(".markdown-code__line"));
    assert.equal(lines.length, source.split("\n").length);
    assert.equal(document.querySelectorAll(".markdown-code__line .markdown-code__line").length, 0);
    assert.ok(lines.every((line) => line.childNodes.length > 0), "空行也应保留占位内容");
  }
});

test("代码块输出转义源码、行号、语言标签和复制按钮", () => {
  const html = codeBlock.renderCodeBlock({
    code: '<script>alert("x")</script>\nconst value = 1;',
    language: "JavaScript",
    label: "示例",
    options: { lineNumbers: true, copy: true }
  });
  const document = parse(html);
  const block = document.querySelector(".markdown-code");
  assert.equal(block.dataset.language, "javascript");
  assert.match(block.querySelector(".code-header").textContent, /示例/);
  assert.equal(block.querySelectorAll(".markdown-code__line").length, 2);
  assert.ok(block.querySelector(".markdown-code__pre--line-numbers"));
  const copy = block.querySelector(".copy-button");
  assert.equal(copy.dataset.copy, '<script>alert("x")</script>\nconst value = 1;');
  assert.equal(block.querySelector("script"), null);
  assert.match(block.querySelector(".markdown-code__content").textContent, /<script>alert\("x"\)<\/script>/);
});

test("高亮结果、无复制、无行号和延迟属性按选项输出", () => {
  const highlighted = '<span class="hljs-keyword">const</span> value = 1;';
  const html = codeBlock.renderCodeBlock({
    code: "const value = 1;",
    language: "js",
    highlightedHtml: highlighted,
    options: { highlight: true, lineNumbers: false, copy: false, wrap: true },
    lazy: true
  });
  const document = parse(html);
  const block = document.querySelector(".markdown-code");
  assert.equal(block.querySelector(".copy-button"), null);
  assert.equal(block.querySelector(".markdown-code__pre--line-numbers"), null);
  assert.ok(block.querySelector(".markdown-code__pre--wrap"));
  assert.equal(block.querySelector(".hljs-keyword").textContent, "const");
  assert.ok(block.hasAttribute("data-lazy-highlight"));
});

test("未指定标签时回退到语言名，默认选项启用复制和行号", () => {
  const document = parse(codeBlock.renderCodeBlock({ code: "echo hi", language: "bash" }));
  const block = document.querySelector(".markdown-code");
  assert.match(block.querySelector(".code-header").textContent, /bash/);
  assert.ok(block.querySelector(".copy-button"));
  assert.ok(block.querySelector(".markdown-code__pre--line-numbers"));
  assert.equal(block.querySelector(".copy-button").dataset.copy, "echo hi");
});
