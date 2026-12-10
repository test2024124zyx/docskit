"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const STYLES_PATH = path.join(__dirname, "..", "styles.css");
const styles = fs.readFileSync(STYLES_PATH, "utf8");

// 字号声明必须使用阶梯变量；相对单位与打印物理单位属于有意保留的例外。
const ALLOWED_LITERAL = [
  /^inherit$/,
  /^12pt$/,                 // 打印使用物理单位
  /^90%$/,                  // 打印外链地址标注
  /^0 !important$/,         // 隐藏按钮文字
  /^0$/,                    // 用图标替换文字时隐藏按钮文案
  /^\.[0-9]+em$/,           // 行内代码等相对正文的微调
  /^var\(--reading-font-size\)$/,   // 正文直接绑定阅读字号
  /^calc\(var\(--reading-font-size\)/
];

function fontSizes() {
  // 排除 --reading-font-size 这类自定义属性声明，只检查真正的 font-size。
  return Array.from(styles.matchAll(/(?<!-)font-size:\s*([^;}]+)/g), (match) => match[1].trim());
}

test("所有字号声明使用阶梯变量或明确的相对单位", () => {
  for (const value of fontSizes()) {
    if (value.startsWith("var(--text-")) continue;
    assert.ok(ALLOWED_LITERAL.some((pattern) => pattern.test(value)), `存在未纳入字号阶梯的字号：${value}`);
  }
});

test("字号阶梯变量完整定义且没有未使用档位", () => {
  const defined = new Set(Array.from(styles.matchAll(/(--text-[a-z0-9]+):/g), (match) => match[1]));
  const used = new Set(Array.from(styles.matchAll(/var\((--text-[a-z0-9]+)/g), (match) => match[1]));
  for (const name of used) assert.ok(defined.has(name), `使用了未定义的字号变量：${name}`);
  for (const name of defined) assert.ok(used.has(name), `字号变量定义了但未使用：${name}`);
});

test("正文标题和表格按阅读字号缩放，不固定在像素尺寸", () => {
  const scaled = [
    /\.markdown-body h2 \{[^}]*font-size: calc\(var\(--reading-font-size\)/,
    /\.markdown-body h3 \{[^}]*font-size: calc\(var\(--reading-font-size\)/,
    /\.markdown-body h4, \.markdown-body h5, \.markdown-body h6 \{[^}]*font-size: calc\(var\(--reading-font-size\)/,
    /\.markdown-body table \{[^}]*font-size: calc\(var\(--reading-font-size\)/
  ];
  for (const pattern of scaled) {
    assert.match(styles, pattern, "正文标题与表格应跟随阅读字号缩放");
  }
});

// 允许保留的高优先级声明只有三类：hidden 语义、无障碍动效兜底、Swagger 焦点竞争。
const ALLOWED_IMPORTANT = [
  /^\[hidden\] \{ display: none !important; \}$/,
  /^body \.api-reference \.swagger-ui :is\(button, a, input, textarea, select\):focus-visible/,
  /^\s*\*, \*::before, \*::after \{ animation-duration: \.01ms !important; transition-duration: \.01ms !important; scroll-behavior: auto !important; \}$/
];

test("!important 仅保留语义兜底与第三方竞争，其余通过特异度或变量解决", () => {
  const lines = styles.split(/\r?\n/).filter((line) => line.includes("!important") && !line.trim().startsWith("/*"));
  for (const line of lines) {
    assert.ok(ALLOWED_IMPORTANT.some((pattern) => pattern.test(line)), `未授权的高优先级声明：${line.trim()}`);
  }
  assert.equal(lines.length, 3, "!important 行数应与白名单一致");
});
