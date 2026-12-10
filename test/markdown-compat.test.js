"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { renderMarkdown } = require("../markdown");

const links = {
  document: (target, hash = "") => `/doc/${target}${hash}`,
  asset: (target) => `/asset/${target}`
};

function render(source, pathName = "guide/test.md") {
  return renderMarkdown(source, pathName, { links });
}

test("HTML 实体和 Emoji 短码在正文转换，代码中保持原样", () => {
  const html = render([
    "空格&nbsp;、版权&copy;、未知&notarealentity;。",
    "",
    "完成 :smile: 和 :+1:，图标 :icon[rocket]。",
    "",
    "`&nbsp; :smile:`",
    "",
    "```text",
    "&copy; :smile:",
    "```"
  ].join("\n")).html;
  assert.match(html, /空格 /);
  assert.match(html, /版权©/);
  assert.match(html, /&amp;notarealentity;/);
  assert.match(html, /😄/);
  assert.match(html, /👍/);
  assert.match(html, /data-icon-name="rocket"/);
  assert.match(html, /<code>&amp;nbsp; :smile:<\/code>/);
  assert.match(html, /&amp;copy; :smile:/);
});

test("平台提示框、详情块和 MkDocs 提示自动转换", () => {
  const html = render([
    "::: tip 标题",
    "**内容**",
    ":::",
    "",
    "::: warning",
    "警告内容",
    ":::",
    "",
    "::: details 详情",
    "- 项目",
    ":::",
    "",
    "!!! note \"说明\"",
    "    这是 MkDocs 内容",
    "",
    "后续段落"
  ].join("\n")).html;
  assert.match(html, /markdown-callout--tip/);
  assert.match(html, /<strong>标题<\/strong>/);
  assert.match(html, /markdown-callout--warning/);
  assert.match(html, /警告内容/);
  assert.match(html, /<details class="markdown-details"><summary>详情<\/summary>[\s\S]*项目/);
  assert.match(html, /markdown-callout--note/);
  assert.match(html, /这是 MkDocs 内容/);
  assert.match(html, /后续段落/);
  // 代码围栏中的容器语法保持原样。
  const code = render("```text\n::: tip\n内容\n:::\n```").html;
  assert.doesNotMatch(code, /markdown-callout/);
  assert.match(code, /::: tip/);
});

test("原生 HTML 按白名单清洗并解析安全标签", () => {
  const html = render([
    "<details open>",
    "<summary>摘要</summary>",
    "",
    "**Markdown 内容**",
    "</details>",
    "",
    "<div align=\"center\">",
    "<kbd>Ctrl</kbd> + <mark>高亮</mark>",
    "<script>alert(1)</script>",
    "<img src=\"images/a.png\" onerror=\"alert(1)\" width=\"120\">",
    "<a href=\"../guide/other.html\">页面</a>",
    "<a href=\"javascript:alert(1)\">危险</a>",
    "</div>",
    "",
    "<table><thead><tr><th>名称</th></tr></thead><tbody><tr><td>值</td></tr></tbody></table>"
  ].join("\n")).html;
  assert.match(html, /<details class="markdown-details" open><summary>摘要<\/summary>[\s\S]*<strong>Markdown 内容<\/strong>/);
  assert.match(html, /<div align="center">/);
  assert.match(html, /<kbd>Ctrl<\/kbd>/);
  assert.match(html, /<mark>高亮<\/mark>/);
  assert.doesNotMatch(html, /<script\b|onerror/i);
  assert.match(html, /<img src="\/asset\/guide\/images\/a\.png"[^>]*width="120"/);
  assert.match(html, /<a href="\/doc\/guide\/other\.md"[^>]*>页面<\/a>/);
  assert.doesNotMatch(html, /javascript:/i);
  assert.match(html, /<table>[\s\S]*<th>名称<\/th>/);
  // 行内 HTML 标签同样保留，安全属性被清洗。
  const inline = render("快捷键 <kbd>Ctrl</kbd>，<span onclick=\"alert(1)\">说明</span>").html;
  assert.match(inline, /<kbd>Ctrl<\/kbd>/);
  assert.match(inline, /<span>说明<\/span>/);
  assert.doesNotMatch(inline, /onclick/i);
});

test("标题属性和 .html 页面链接按兼容规则转换", () => {
  const rendered = render([
    "## 自定义标题 {#custom-id .accent}",
    "",
    "Setext 标题 {#setext-id}",
    "---",
    "",
    "[页面](../guide/other.html#part)"
  ].join("\n"));
  assert.match(rendered.html, /<h2 id="custom-id">自定义标题<\/h2>/);
  assert.match(rendered.html, /<h2 id="setext-id">Setext 标题<\/h2>/);
  assert.doesNotMatch(rendered.html, /\{#/);
  assert.deepEqual(rendered.headings.map((heading) => heading.id), ["custom-id", "setext-id"]);
  assert.match(rendered.html, /href="\/doc\/guide\/other\.md#part"/);
});

test("不安全 HTML、未知容器和 MDX 组件显示带提示的源码回退", () => {
  const script = render("<script>alert(1)</script>");
  assert.match(script.html, /markdown-callout--warning/);
  assert.match(script.html, /已按源码展示/);
  assert.match(script.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(script.compatibility.length, 1);

  const tabs = render("::: tabs\n内容\n:::");
  assert.match(tabs.html, /无法自动转换/);
  assert.match(tabs.html, /::: tabs/);
  assert.equal(tabs.compatibility.length, 1);

  const mdx = render([
    "import Tabs from \"./Tabs\";",
    "",
    "<Tabs>",
    "内容",
    "</Tabs>"
  ].join("\n"));
  assert.match(mdx.html, /MDX\/ESM/);
  assert.match(mdx.html, /组件/);
  assert.match(mdx.html, /import Tabs/);
  assert.ok(mdx.compatibility.length >= 2);
});

test("Tabs 代码页和普通页转换为代码组或详情块", () => {
  const codeTabs = render([
    "<Tabs>",
    "<TabItem value=\"js\" label=\"JavaScript\">",
    "```js",
    "const a = 1;",
    "```",
    "</TabItem>",
    "<TabItem value=\"py\" label=\"Python\">",
    "```python",
    "a = 1",
    "```",
    "</TabItem>",
    "</Tabs>"
  ].join("\n")).html;
  assert.match(codeTabs, /markdown-code-group/);
  assert.match(codeTabs, /JavaScript/);
  assert.match(codeTabs, /Python/);
  assert.match(codeTabs, /const a = 1;/);

  const proseTabs = render("::: tabs\n@tab 说明\n**正文**\n@tab 代码\n内容\n:::");
  assert.match(proseTabs.html, /<details class="markdown-details"><summary>说明<\/summary>[\s\S]*<strong>正文<\/strong>/);
  assert.match(proseTabs.html, /summary>代码<\/summary>/);

  const componentProse = render("<Tabs>\n<TabItem label=\"一\">\n第一页\n</TabItem>\n<TabItem label=\"二\">\n第二页\n</TabItem>\n</Tabs>").html;
  assert.match(componentProse, /<summary>一<\/summary>/);
  assert.match(componentProse, /<summary>二<\/summary>/);
  assert.match(componentProse, /第一页/);
  assert.match(componentProse, /第二页/);

  const fencedMarker = render("::: tabs\n@tab 代码\n```text\n@tab 不是标签\n```\n:::").html;
  assert.match(fencedMarker, /markdown-code-group/);
  assert.match(fencedMarker, /@tab 不是标签/);
});

test("HTML 块占位符不会进入自动摘要", () => {
  const rendered = render("# 标题\n\n<div align=\"center\">内容</div>");
  assert.equal(rendered.presentation.openingParagraph, "");
});

test("普通英文段落不会被误判为 MDX，未闭合组件不吞掉后续正文", () => {
  const prose = render("export this file after testing.\n\nimport data when ready.");
  assert.doesNotMatch(prose.html, /无法自动转换/);
  assert.match(prose.html, /export this file after testing/);
  assert.match(prose.html, /import data when ready/);

  const unclosed = render("<Unknown>\n\n后续正文");
  assert.match(unclosed.html, /无法自动转换/);
  assert.match(unclosed.html, /后续正文/);
});

test("HTML 媒体源和 srcset 按文档资源路径重写，外部链接安全打开", () => {
  const html = render([
    "<a href=\"https://example.com/path\">外链</a>",
    "",
    "<video controls src=\"media/demo.mp4\" poster=\"images/poster.png\"><source src=\"media/demo.webm\" type=\"video/webm\"></video>",
    "",
    "<picture><source srcset=\"images/a.png 1x, images/b.png 2x\"><img src=\"images/a.png\"></picture>"
  ].join("\n")).html;
  assert.match(html, /<a href="https:\/\/example\.com\/path" target="_blank" rel="noreferrer">外链<\/a>/);
  assert.match(html, /<video controls/);
  assert.match(html, /src="\/asset\/guide\/media\/demo\.mp4"/);
  assert.match(html, /poster="\/asset\/guide\/images\/poster\.png"/);
  assert.match(html, /src="\/asset\/guide\/media\/demo\.webm"/);
  assert.match(html, /srcset="\/asset\/guide\/images\/a\.png 1x, \/asset\/guide\/images\/b\.png 2x"/);
  assert.match(html, /<img src="\/asset\/guide\/images\/a\.png"/);
});

test("HTML 注释被忽略，未闭合的平台容器回退为源码", () => {
  const comments = render("前文\n\n<!-- 隐藏说明 -->\n\n后文").html;
  assert.doesNotMatch(comments, /隐藏说明/);
  assert.match(comments, /前文/);
  assert.match(comments, /后文/);

  const unclosed = render("::: tip\n没有闭合");
  assert.match(unclosed.html, /未闭合的 ::: tip 容器/);
  assert.match(unclosed.html, /::: tip/);
  assert.equal(unclosed.compatibility.length, 1);
});

test("重复的自定义标题 id 会稳定去重", () => {
  const rendered = render("## 一 {#same-id}\n\n## 二 {#same-id}\n\n## 三 {#same-id}");
  assert.deepEqual(rendered.headings.map((heading) => heading.id), ["same-id", "same-id-2", "same-id-3"]);
  assert.match(rendered.html, /<h2 id="same-id-3">三<\/h2>/);
});

test("未知行内标签和危险资源保持可见但不可执行", () => {
  const html = render([
    "<widget>自定义内容</widget>",
    "",
    "<img src=\"data:text/html,<script>alert(1)</script>\">",
    "",
    "<iframe src=\"https://example.com\"></iframe>"
  ].join("\n")).html;
  assert.match(html, /&lt;widget&gt;/);
  assert.match(html, /自定义内容/);
  assert.doesNotMatch(html, /<widget\b/);
  assert.doesNotMatch(html, /data:text\/html/i);
  assert.doesNotMatch(html, /<iframe\b/);
  assert.match(html, /&lt;iframe/);
});
