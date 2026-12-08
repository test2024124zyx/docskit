/* 文档代码块与 API 请求示例共用同一套结构、行包装和复制按钮。 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DocsKitCodeBlockCore = factory();
})(typeof window === "undefined" ? globalThis : window, function () {
  "use strict";

  const DEFAULT_CODE_LANGUAGE = "code";
  const DEFAULT_CODE_OPTIONS = { highlight: true, lineNumbers: true, copy: true, wrap: false };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
  }

  function normalizeCodeOptions(value) {
    const input = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return Object.fromEntries(Object.entries(DEFAULT_CODE_OPTIONS).map(([key, fallback]) => [key, typeof input[key] === "boolean" ? input[key] : fallback]));
  }

  // 跨行高亮标签逐行闭合并重开，复制内容和行号不受嵌套 span 影响。
  function wrapHighlightedCode(html) {
    const source = String(html);
    const openTags = [];
    const lines = [];
    let line = "";
    let offset = 0;
    const append = () => {
      const empty = line.replace(/<\/?span\b[^>]*>/g, "") === "";
      lines.push(`<span class="markdown-code__line"${empty ? ' data-code-empty=""' : ""}>${line}${empty ? " " : ""}${"</span>".repeat(openTags.length)}</span>`);
      line = openTags.join("");
    };
    for (const token of source.matchAll(/<\/?span\b[^>]*>|\n/g)) {
      line += source.slice(offset, token.index);
      if (token[0] === "\n") append();
      else {
        line += token[0];
        if (token[0].startsWith("</")) openTags.pop();
        else openTags.push(token[0]);
      }
      offset = token.index + token[0].length;
    }
    line += source.slice(offset);
    append();
    return lines.join("");
  }

  function renderCodeHeader({ label, language, code, copy = true }) {
    const copyButton = copy ? `<button class="copy-button" type="button" data-copy="${escapeHtml(code)}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="1.5" /><path d="M5 16V5a1 1 0 0 1 1-1h11" /></svg><span>复制</span></button>` : "";
    return `<div class="code-header"><span>${escapeHtml(label || language)}</span>${copyButton}</div>`;
  }

  function renderCodeBlock({ code, language = DEFAULT_CODE_LANGUAGE, label = "", highlightedHtml, options = {}, lazy = false }) {
    const settings = normalizeCodeOptions(options);
    const source = String(code || "");
    const normalizedLanguage = String(language || DEFAULT_CODE_LANGUAGE).toLowerCase();
    const highlighted = highlightedHtml !== undefined;
    const preClasses = ["markdown-code__pre", settings.lineNumbers ? "markdown-code__pre--line-numbers" : "", settings.wrap ? "markdown-code__pre--wrap" : ""].filter(Boolean).join(" ");
    const codeClasses = ["markdown-code__content", highlighted ? "hljs" : ""].filter(Boolean).join(" ");
    const content = wrapHighlightedCode(highlighted ? highlightedHtml : escapeHtml(source));
    const header = renderCodeHeader({ label, language: normalizedLanguage, code: source, copy: settings.copy });
    return `<div class="code-block markdown-code" data-language="${escapeHtml(normalizedLanguage)}"${lazy ? ` data-lazy-highlight="${escapeHtml(normalizedLanguage)}"` : ""}>${header}<pre class="${preClasses}"><code class="${codeClasses}">${content}</code></pre></div>`;
  }

  return { escapeHtml, normalizeCodeOptions, wrapHighlightedCode, renderCodeHeader, renderCodeBlock, DEFAULT_CODE_LANGUAGE };
});
