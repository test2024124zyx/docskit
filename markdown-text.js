"use strict";

const YAML = require("yaml");

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
}

function normalizeSource(source) {
  return String(source ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function parseValue(value) {
  const trimmed = String(value ?? "").trim();
  try {
    const parsed = YAML.parse(trimmed, { schema: "core" });
    if (parsed === null || ["string", "number", "boolean"].includes(typeof parsed) || Array.isArray(parsed)) return parsed;
  } catch { /* 宽容阅读损坏字段，发布校验另行报告准确位置。 */ }
  return trimmed;
}

function splitFrontMatter(source) {
  const lines = normalizeSource(source).split("\n");
  if (lines[0].trim() !== "---") return { attributes: {}, body: source };
  const end = lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)\s*$/.test(line));
  if (end < 0) return { attributes: {}, body: source };
  let attributes = {};
  try {
    const parsed = YAML.parse(lines.slice(1, end).join("\n"), { schema: "core", prettyErrors: false });
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) attributes = parsed;
  } catch {
    // 阅读模式兼容历史简单字段；构建检查使用严格 YAML 校验。
    lines.slice(1, end).forEach((line) => {
      const match = line.match(/^\s*([\w-]+)\s*:\s*(.*)$/);
      if (match && !match[1].startsWith("#")) attributes[match[1]] = parseValue(match[2]);
    });
  }
  return { attributes, body: lines.slice(end + 1).join("\n") };
}

function stripMarkdown(value) {
  return String(value ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/<((?:https?:\/\/|mailto:)[^>]+)>/gi, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^[ \t]*[-+*] |^[ \t]*\d+[.)] /gm, "")
    .replace(/[>*_`~]/g, "")
    .replace(/\\([\\`*{}\[\]()#+\-.!_>~|])/g, "$1")
    .replace(/\s+/g, " ").trim();
}

function humanizeName(value) {
  const clean = String(value || "").replace(/\.(markdown|md)$/i, "").replace(/^\d+[-_. ]*/, "").replace(/[-_]+/g, " ").trim();
  if (!clean) return String(value || "");
  if (/^(readme|index)$/i.test(clean)) return "首页";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function isEscapedAt(source, index) {
  let slashCount = 0;
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === "\\"; cursor -= 1) slashCount += 1;
  return slashCount % 2 === 1;
}

// 仅剥离以空白分隔的 ATX 收尾井号，保留 C# 等紧贴正文的井号与转义井号。
function stripAtxClosingHashes(value) {
  const trimmed = String(value ?? "").trim();
  if (/^#+$/.test(trimmed)) return "";
  return trimmed.replace(/[ \t]+#+$/, "").trim();
}

// 兼容 VuePress/Docusaurus 标题属性语法：仅识别全部由 #id 或 .class 组成的属性块，保留路径参数等字面花括号。
function splitHeadingAttributes(value) {
  const text = String(value ?? "");
  const match = text.match(/\s*\{([^{}]+)\}\s*$/);
  if (!match) return { text: text.trim(), id: "" };
  const braceIndex = text.indexOf("{", match.index);
  if (braceIndex >= 0 && isEscapedAt(text, braceIndex)) return { text: text.trim(), id: "" };
  const tokens = match[1].trim().split(/\s+/).filter(Boolean);
  if (!tokens.length || !tokens.every((token) => /^[#.][\w\u4e00-\u9fff-]+$/.test(token))) {
    return { text: text.trim(), id: "" };
  }
  const idToken = tokens.find((token) => token.startsWith("#"));
  return {
    text: text.slice(0, match.index).trim(),
    id: idToken ? idToken.slice(1) : ""
  };
}

function firstHeading(source) {
  const lines = normalizeSource(source).split("\n");
  let fence = null;
  let inMath = false;
  let inHtmlComment = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (inHtmlComment) {
      if (line.includes("-->")) inHtmlComment = false;
      continue;
    }
    if (fence) {
      if (new RegExp(`^\\s{0,3}${fence.character}{${fence.length},}\\s*$`).test(line)) fence = null;
      continue;
    }
    if (inMath) {
      if (/^\s{0,3}\$\$\s*$/.test(line)) inMath = false;
      continue;
    }
    if (/^\s{0,3}<!--/.test(line)) {
      if (!line.includes("-->")) inHtmlComment = true;
      continue;
    }
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      fence = { character: fenceMatch[1][0], length: fenceMatch[1].length };
      continue;
    }
    if (/^\s{0,3}\$\$\s*$/.test(line)) {
      inMath = true;
      continue;
    }
    if (/^(?: {4}|\t)/.test(line)) continue;
    const atx = line.match(/^\s{0,3}#{1,6}[ \t]+(.+?)\s*$/);
    if (atx) {
      const text = splitHeadingAttributes(stripAtxClosingHashes(atx[1])).text;
      if (text) return stripMarkdown(text);
      continue;
    }
    if (
      index + 1 < lines.length
      && line.trim()
      && !/^\s{0,3}(?:>|[-+*]\s|\d+[.)]\s|:::\s)/.test(line)
      && !/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)
      && /^(?:\s{0,3}=+|\s{0,3}-+)\s*$/.test(lines[index + 1])
    ) {
      const text = splitHeadingAttributes(line.trim()).text;
      if (text) return stripMarkdown(text);
    }
  }
  return "";
}

function firstParagraph(source) {
  const paragraph = [];
  for (const line of normalizeSource(source).split("\n")) {
    if (!line.trim()) { if (paragraph.length) break; continue; }
    if (/^\s{0,3}#{1,6}\s+/.test(line) || /^\s*(```|~~~)/.test(line)) continue;
    paragraph.push(line.trim());
  }
  return stripMarkdown(paragraph.join(" ")).slice(0, 130);
}

module.exports = {
  escapeHtml,
  normalizeSource,
  parseValue,
  splitFrontMatter,
  stripMarkdown,
  humanizeName,
  stripAtxClosingHashes,
  splitHeadingAttributes,
  firstHeading,
  firstParagraph
};
