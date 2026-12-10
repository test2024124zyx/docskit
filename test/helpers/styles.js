"use strict";

const fs = require("node:fs");
const path = require("node:path");

// 与 index.html 的 link 顺序保持一致：样式的层叠依赖该顺序。
const STYLE_FILES = [
  "css/base.css",
  "css/layout.css",
  "css/markdown.css",
  "css/reader.css",
  "css/api.css",
  "css/overrides.css",
  "css/print.css"
];
const ROOT = path.resolve(__dirname, "..", "..");

// 测试按加载顺序合并全部样式，规则匹配不受文件拆分影响。
function readStyles() {
  return STYLE_FILES.map((file) => fs.readFileSync(path.join(ROOT, file), "utf8")).join("\n");
}

module.exports = { STYLE_FILES, readStyles };
