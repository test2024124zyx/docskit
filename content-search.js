"use strict";

const { parseMarkdown, stripMarkdown, slugify, collectHeadingIds, collectUsedFootnotes } = require("./markdown");
const compat = require("./markdown-compat");
const { normalizeSearchText, countTerms } = require("./search-core");

function restoreCompatText(value, blocks) {
  let result = String(value || "");
  if (!blocks || !blocks.size) return result;
  for (const [token, html] of blocks) {
    if (!result.includes(token)) continue;
    result = result.split(token).join(stripMarkdown(html));
  }
  return result;
}

// 与渲染器共用兼容预处理、标题 ID 分配和引用脚注收集，确保搜索锚点与页面实际展示一致。
function buildSearchFields(body, documentPath) {
  const prepared = compat.prepare(body);
  const parsed = parseMarkdown(prepared.markdown, documentPath);
  const sections = [];
  const headingIds = new Set();
  let current = { id: "", title: "", text: "", code: "" };
  let headingCount = 0;
  const append = (value, isCode = false) => {
    const source = restoreCompatText(value, prepared.blocks);
    if (isCode) current.code += `\n${source}`;
    else {
      current.text += `\n${stripMarkdown(source)}`;
      // 行内代码同样包含接口标识；保留其中的下划线等语义字符。
      for (const match of source.matchAll(/(`+)([\s\S]*?)\1/g)) current.code += `\n${match[2]}`;
    }
  };
  const visit = (nodes) => {
    for (const node of nodes) {
      if (node.type === "heading") {
        if (current.id || current.text.trim() || current.code.trim()) sections.push(current);
        headingCount += 1;
        const base = node.id || slugify(node.text, headingCount);
        let id = base;
        let suffix = 2;
        while (headingIds.has(id)) id = `${base}-${suffix++}`;
        headingIds.add(id);
        current = { id, title: stripMarkdown(node.text), text: "", code: "" };
      } else if (node.type === "code" || node.type === "math") append(node.code, true);
      else if (node.type === "paragraph") append(node.lines.join("\n"));
      else if (node.type === "details") {
        if (node.title) append(node.title);
        visit(node.children);
      } else if (node.type === "table") {
        append(node.header.join(" "));
        node.rows.forEach((row) => append(row.join(" ")));
      } else if (node.type === "list") node.items.forEach((item) => visit(item.children));
      else if (node.children) visit(node.children);
    }
  };
  visit(parsed.nodes);
  if (current.id || current.text.trim() || current.code.trim()) sections.push(current);
  // 仅收录正文实际引用并展示的脚注；未引用的脚注定义不进入搜索索引。
  const reservedIds = collectHeadingIds(parsed.nodes);
  for (const footnote of collectUsedFootnotes(parsed, documentPath, reservedIds)) {
    current = { id: footnote.id, title: "", text: "", code: "" };
    visit(footnote.nodes);
    if (current.text.trim() || current.code.trim()) sections.push(current);
  }
  const normalized = sections.map((section) => ({ ...section, text: section.text.trim(), code: section.code.trim() }));
  const plainBody = normalized.map((section) => [section.title, section.text, section.code].filter(Boolean).join("\n")).join("\n");
  // 词频统计用于 BM25 评分；章节仍保留原文用于摘要和锚点。
  const termCounts = Object.create(null);
  let termLength = 0;
  for (const section of normalized) {
    const counts = countTerms(`${section.title}\n${section.text}\n${section.code}`);
    for (const [term, count] of Object.entries(counts)) termCounts[term] = (termCounts[term] || 0) + count;
    termLength += Object.values(counts).reduce((sum, count) => sum + count, 0);
  }
  return { plainBody, searchText: normalizeSearchText(plainBody), sections: normalized, termCounts, termLength };
}

module.exports = { buildSearchFields };
