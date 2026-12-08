"use strict";

const hljs = require("highlight.js/lib/common");
const { escapeHtml } = require("./markdown-text");
const codeBlock = require("./code-block-core");

const DEFAULT_CODE_LANGUAGE = codeBlock.DEFAULT_CODE_LANGUAGE;
const LAZY_HIGHLIGHT_LINE_THRESHOLD = 100;
const LAZY_HIGHLIGHT_CHARACTER_THRESHOLD = 20000;
const MATH_LANGUAGES = new Set(["math", "latex", "tex"]);

function highlightedCode(code, language) {
  const normalized = String(language || "").toLowerCase();
  if (!["code", "plain", "text", "txt"].includes(normalized) && hljs.getLanguage(normalized)) {
    try { return hljs.highlight(code, { language: normalized, ignoreIllegals: true }).value; }
    catch { /* 语言插件失败时保留安全的原始代码。 */ }
  }
  return escapeHtml(code);
}

function normalizeCodeOptions(value) {
  return codeBlock.normalizeCodeOptions(value);
}

function renderCodeHeader(node, options) {
  return codeBlock.renderCodeHeader({ label: node.label, language: node.language, code: node.code, copy: options.copy });
}

const wrapHighlightedCode = codeBlock.wrapHighlightedCode;

function renderCodeBlock(node, options = {}, renderMathBlock) {
  const settings = normalizeCodeOptions(options);
  const language = String(node.language || DEFAULT_CODE_LANGUAGE).toLowerCase();
  const header = renderCodeHeader(node, settings);
  if (MATH_LANGUAGES.has(language)) return `<div class="code-block markdown-code" data-language="${escapeHtml(language)}">${header}${renderMathBlock(node.code)}</div>`;
  if (language === "mermaid") return `<div class="code-block markdown-code markdown-diagram" data-language="mermaid">${header}<div class="markdown-mermaid__source" data-mermaid-source>${escapeHtml(node.code)}</div><pre class="markdown-mermaid__fallback"><code>${escapeHtml(node.code)}</code></pre></div>`;
  const source = String(node.code || "");
  const lazy = settings.highlight && (source.length > LAZY_HIGHLIGHT_CHARACTER_THRESHOLD || source.split("\n").length > LAZY_HIGHLIGHT_LINE_THRESHOLD);
  return codeBlock.renderCodeBlock({
    code: source,
    language,
    label: node.label,
    // 超过阈值的代码块由浏览器延迟高亮，服务端只输出安全的转义源码。
    highlightedHtml: settings.highlight && !lazy ? highlightedCode(source, language) : undefined,
    options: settings,
    lazy
  });
}

function renderCodeGroup(node, groupIndex, options, renderMathBlock) {
  const groupId = `code-group-${groupIndex}`;
  const tabs = node.children.map((child, index) => `<button type="button" role="tab" id="${groupId}-tab-${index}" data-code-tab data-code-language="${escapeHtml(child.language)}" aria-controls="${groupId}-panel-${index}" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}">${escapeHtml(child.label || child.language)}</button>`).join("");
  const panels = node.children.map((child, index) => `<div role="tabpanel" data-code-panel id="${groupId}-panel-${index}" aria-labelledby="${groupId}-tab-${index}"${index ? " hidden" : ""}>${renderCodeBlock(child, options, renderMathBlock)}</div>`).join("");
  return `<div class="markdown-code-group" data-code-group="${escapeHtml(node.key || "language")}"><div role="tablist" aria-label="代码示例语言">${tabs}</div>${panels}</div>`;
}

module.exports = { renderCodeBlock, renderCodeGroup, wrapHighlightedCode, normalizeCodeOptions };
