/* Markdown 兼容层：转换常见平台语法、清洗原生 HTML，并把无法转换的内容以源码回退。 */
"use strict";

const sanitizeHtml = require("sanitize-html");
const { decodeEntity } = require("html-entities");
const emoji = require("node-emoji");
const { escapeHtml } = require("./markdown-text");

const getEmoji = typeof emoji.get === "function"
  ? (name) => emoji.get(name)
  : (name) => emoji.default?.get?.(name);
const TOKEN_PREFIX = "DOCSKITCOMPAT";
const TOKEN_SUFFIX = "END";
const FALLBACK_NOTICE = "此内容使用了无法自动转换的语法，已按源码展示";
const MAX_FALLBACK_LINES = 500;

const CALLOUT_TYPES = {
  note: "NOTE",
  info: "NOTE",
  tip: "TIP",
  hint: "TIP",
  important: "IMPORTANT",
  warning: "WARNING",
  warn: "WARNING",
  caution: "CAUTION",
  danger: "CAUTION",
  error: "CAUTION"
};

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const UNSAFE_TAGS = new Set(["script", "style", "iframe", "object", "embed", "form", "input", "button", "textarea", "select", "option", "link", "meta", "base"]);
const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "caption", "center", "col", "colgroup", "dd", "details",
  "dialog", "dir", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "h1", "h2", "h3",
  "h4", "h5", "h6", "header", "hgroup", "hr", "html", "li", "main", "menu", "nav", "ol", "p", "picture",
  "pre", "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul", "video", "audio", ...UNSAFE_TAGS
]);

const ALLOWED_TAGS = [
  "a", "abbr", "audio", "b", "blockquote", "br", "caption", "center", "cite", "code", "col", "colgroup",
  "dd", "del", "details", "div", "dl", "dt", "em", "figcaption", "figure", "h1", "h2", "h3", "h4",
  "h5", "h6", "hr", "i", "img", "ins", "kbd", "li", "mark", "ol", "p", "picture", "pre", "q", "s",
  "section", "small", "source", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td",
  "tfoot", "th", "thead", "tr", "u", "ul", "video", "wbr"
];
const ALLOWED_TAG_SET = new Set(ALLOWED_TAGS);
const ALLOWED_ATTRIBUTES = {
  a: ["href", "title", "target", "rel"],
  abbr: ["title"],
  audio: ["src", "controls", "preload"],
  col: ["span"],
  colgroup: ["span"],
  details: ["open"],
  div: ["align"],
  img: ["src", "alt", "title", "width", "height", "loading"],
  ol: ["start"],
  p: ["align"],
  source: ["src", "srcset", "type", "media"],
  table: ["align"],
  td: ["colspan", "rowspan", "align"],
  th: ["colspan", "rowspan", "align"],
  video: ["src", "controls", "poster", "width", "height", "preload"]
};

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeDocHref(value) {
  const href = String(value || "");
  if (!href || /^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith("#") || href.startsWith("//")) return href;
  return href.replace(/\.html?(?=(?:#|$))/i, ".md");
}

function resolveWith(callback, value) {
  if (typeof callback !== "function") return null;
  try { return callback(value); } catch { return null; }
}

function resolveLinkHref(href, resolvers) {
  const normalized = normalizeDocHref(href);
  const resolved = resolveWith(resolvers.resolveLink, normalized);
  if (!resolved) return normalized;
  if (!resolved.href || resolved.href === "#") return normalized.startsWith("#") ? normalized : "";
  return { href: resolved.href, external: Boolean(resolved.external) };
}

function resolveImageHref(src, resolvers) {
  if (!src) return "";
  if (/^data:/i.test(src) && !/^data:image\/(?:gif|jpeg|jpg|png|svg\+xml|webp);/i.test(src)) return "";
  const resolved = resolveWith(resolvers.resolveImage, src);
  return resolved?.href && resolved.href !== "#" ? resolved.href : "";
}

function rewriteSrcset(value, resolvers) {
  return String(value || "").split(",").map((part) => {
    const pieces = part.trim().split(/\s+/);
    if (!pieces[0]) return "";
    const href = resolveImageHref(pieces[0], resolvers);
    return href ? [href, ...pieces.slice(1)].join(" ") : "";
  }).filter(Boolean).join(", ");
}

function sanitizerOptions(resolvers = {}) {
  return {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: ALLOWED_ATTRIBUTES,
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: {
      img: ["http", "https", "data"],
      source: ["http", "https"],
      video: ["http", "https"],
      audio: ["http", "https"]
    },
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      a(tagName, attribs) {
        const next = { ...attribs };
        if (next.href) {
          const resolved = resolveLinkHref(next.href, resolvers);
          if (resolved) {
            next.href = resolved.href;
            if (resolved.external) { next.target = "_blank"; next.rel = "noreferrer"; }
          } else delete next.href;
        }
        return { tagName, attribs: next };
      },
      img(tagName, attribs) {
        const next = { ...attribs };
        const src = resolveImageHref(next.src, resolvers);
        if (src) next.src = src;
        else delete next.src;
        next.loading = "lazy";
        return { tagName, attribs: next };
      },
      source(tagName, attribs) {
        const next = { ...attribs };
        const src = resolveImageHref(next.src, resolvers);
        if (src) next.src = src;
        else delete next.src;
        if (next.srcset) {
          const srcset = rewriteSrcset(next.srcset, resolvers);
          if (srcset) next.srcset = srcset;
          else delete next.srcset;
        }
        return { tagName, attribs: next };
      },
      video(tagName, attribs) {
        const next = { ...attribs };
        const src = resolveImageHref(next.src, resolvers);
        if (src) next.src = src;
        else delete next.src;
        const poster = resolveImageHref(next.poster, resolvers);
        if (poster) next.poster = poster;
        else delete next.poster;
        return { tagName, attribs: next };
      },
      audio(tagName, attribs) {
        const next = { ...attribs };
        const src = resolveImageHref(next.src, resolvers);
        if (src) next.src = src;
        else delete next.src;
        return { tagName, attribs: next };
      }
    }
  };
}

function normalizeVoidTags(html) {
  return String(html || "").replace(/<\/(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)>/gi, "");
}

function sanitizeFragment(raw, resolvers) {
  return normalizeVoidTags(sanitizeHtml(String(raw || ""), sanitizerOptions(resolvers))).trim();
}

function longestBacktickRun(value) {
  return Math.max(0, ...(String(value || "").match(/`+/g) || []).map((run) => run.length));
}

function trimBlankLines(lines) {
  const result = [...lines];
  while (result.length && !result[0].trim()) result.shift();
  while (result.length && !result[result.length - 1].trim()) result.pop();
  return result;
}

function stripCommonIndent(lines) {
  const indents = lines.filter((line) => line.trim()).map((line) => {
    const match = line.match(/^[ \t]*/)?.[0] || "";
    return match.replace(/\t/g, "    ").length;
  });
  const amount = indents.length ? Math.min(...indents) : 0;
  return lines.map((line) => {
    if (!line.trim()) return "";
    return line.replace(new RegExp(`^[ \\t]{0,${amount}}`), "");
  });
}

function fallbackLines(raw, reason, lineNumber, warnings) {
  const fence = "`".repeat(Math.max(3, longestBacktickRun(raw) + 1));
  if (warnings) warnings.push({ line: lineNumber, type: "fallback", message: reason });
  return [
    "> [!WARNING]",
    `> ${FALLBACK_NOTICE}${reason ? `（${reason}）` : ""}。`,
    "",
    `${fence}text`,
    raw.replace(/\s+$/, ""),
    fence,
    ""
  ];
}

function calloutLines(lines, type, title) {
  const body = trimBlankLines(stripCommonIndent(lines));
  const output = [`> [!${type}]`];
  if (title) output.push(`> **${title}**`, ">");
  if (!body.length) output.push(">");
  else output.push(...body.map((line) => line ? `> ${line}` : ">"));
  return ["", ...output, ""];
}

function detailsLines(lines, title, open = false) {
  const body = trimBlankLines(stripCommonIndent(lines));
  return ["", `::: ${open ? "details-open" : "details"} ${title || "详细信息"}`, ...body, ":::", ""];
}

function cleanTitle(value) {
  let text = String(value || "").replace(/[\r\n]+/g, " ").replace(/:::/g, "：").trim();
  // Docusaurus 支持 :::tip[标题] 的方括号标题写法。
  if (/^\[.*\]$/.test(text)) text = text.slice(1, -1).trim();
  return text;
}

function parseSingleCodeBlock(body) {
  const lines = String(body || "").trim().split("\n");
  if (lines.length < 2) return null;
  const opening = lines[0].match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/);
  if (!opening) return null;
  const fence = { character: opening[1][0], length: opening[1].length };
  if (!fenceClose(lines[lines.length - 1], fence)) return null;
  // 若中间行已关闭围栏，说明标签页包含多块或混合正文，不能合并为单一代码块。
  for (let index = 1; index < lines.length - 1; index += 1) {
    if (fenceClose(lines[index], fence)) return null;
  }
  return { language: opening[2] || "text", code: lines.slice(1, -1).join("\n") };
}

function tabsToMarkdown(tabs) {
  if (!Array.isArray(tabs) || !tabs.length) return null;
  const blocks = tabs.map((tab) => parseSingleCodeBlock(tab.body));
  if (blocks.every(Boolean)) {
    const output = ["::: code-group tabs"];
    blocks.forEach((block, index) => {
      const label = (tabs[index].label || `Tab ${index + 1}`).replace(/[\[\]]/g, "");
      const fence = "`".repeat(Math.max(3, longestBacktickRun(block.code) + 1));
      output.push(`${fence}${block.language || "text"} [${label}]`, block.code, fence);
    });
    output.push(":::", "");
    return output;
  }
  return tabs.flatMap((tab, index) => detailsLines(String(tab.body).split("\n"), tab.label || `Tab ${index + 1}`));
}

function tabsFromComponent(raw) {
  const opening = String(raw || "").match(/^<Tabs\b[^>]*>/i);
  if (!opening) return null;
  const inner = String(raw).slice(opening[0].length).replace(/<\/Tabs\s*>\s*$/i, "");
  const pattern = /<(?:TabItem|Tab)\b([^>]*)>([\s\S]*?)<\/(?:TabItem|Tab)\s*>/gi;
  const tabs = [];
  let match;
  while ((match = pattern.exec(inner))) {
    const attributes = match[1];
    const label = attributes.match(/\b(?:label|title)\s*=\s*"([^"]*)"/i)?.[1]
      || attributes.match(/\b(?:label|title)\s*=\s*'([^']*)'/i)?.[1]
      || attributes.match(/\bvalue\s*=\s*"([^"]*)"/i)?.[1]
      || "";
    tabs.push({
      label: cleanTitle(stripHtmlText(label)) || `Tab ${tabs.length + 1}`,
      body: match[2].trim()
    });
  }
  pattern.lastIndex = 0;
  const leftover = inner.replace(pattern, "").trim();
  if (!tabs.length || leftover) return null;
  return tabs;
}

function tabsFromContainer(lines) {
  const tabs = [];
  let current = null;
  let fence = null;
  for (const line of lines || []) {
    if (fence) {
      current?.body.push(line);
      if (fenceClose(line, fence)) fence = null;
      continue;
    }
    const opening = fenceStart(line);
    if (opening) {
      if (!current) return null;
      fence = opening;
      current.body.push(line);
      continue;
    }
    const marker = line.match(/^\s*@tab\s+(.*)$/i);
    if (marker) {
      if (current) tabs.push(current);
      current = { label: cleanTitle(marker[1]), body: [] };
      continue;
    }
    if (!current) {
      if (line.trim()) return null;
      continue;
    }
    current.body.push(line);
  }
  if (current) tabs.push(current);
  return tabs.length ? tabs.map((tab) => ({ ...tab, body: tab.body.join("\n") })) : null;
}

function fenceStart(line) {
  const match = String(line || "").match(/^\s{0,3}(`{3,}|~{3,})/);
  return match ? { character: match[1][0], length: match[1].length } : null;
}

function fenceClose(line, fence) {
  return new RegExp(`^\\s{0,3}${fence.character === "`" ? "`" : "~"}{${fence.length},}\\s*$`).test(line);
}

function collectContainer(lines, start) {
  let depth = 0;
  let fence = null;
  let index = start + 1;
  for (; index < lines.length; index += 1) {
    const line = lines[index];
    if (fence) {
      if (fenceClose(line, fence)) fence = null;
      continue;
    }
    const startFence = fenceStart(line);
    if (startFence) {
      fence = startFence;
      continue;
    }
    if (/^\s{0,3}:::\s*$/.test(line)) {
      if (depth === 0) return { end: index + 1, content: lines.slice(start + 1, index), closed: true };
      depth -= 1;
    } else if (/^\s{0,3}:::\s*\S/.test(line)) {
      depth += 1;
    }
  }
  return { end: lines.length, content: lines.slice(start + 1), closed: false };
}

function collectMkDocs(lines, start) {
  let index = start + 1;
  const content = [];
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      content.push("");
      index += 1;
      continue;
    }
    if (!/^(?: {4}|\t)/.test(line)) break;
    content.push(line.replace(/^(?: {4}|\t)/, ""));
    index += 1;
  }
  return { end: index, content: trimBlankLines(content) };
}

function collectComponent(lines, start, closing) {
  const close = new RegExp(`</${escapeRegExp(closing)}\\s*>`, "i");
  for (let index = start + 1; index < lines.length && index - start <= MAX_FALLBACK_LINES; index += 1) {
    if (close.test(lines[index])) return index + 1;
  }
  // 找不到闭合组件时只保留当前段落，不能把后续正文当成组件源码吞掉。
  let end = start + 1;
  while (end < lines.length && lines[end].trim() && end - start <= MAX_FALLBACK_LINES) end += 1;
  return end;
}

function isMdxStatement(line) {
  return /^\s*import\s+(?:[\w$*{},\s]+\s+from\s+)?["'][^"']+["'];?\s*$/.test(line)
    || /^\s*export\s+(?:default\b|const\b|let\b|var\b|function\b|class\b|\{)/.test(line);
}

function collectHtmlBlock(lines, start, tag) {
  const lower = tag.toLowerCase();
  if (VOID_TAGS.has(lower)) return { end: start + 1, raw: lines[start] };
  const close = new RegExp(`</${escapeRegExp(lower)}\\s*>`, "i");
  // 先在同名闭合标签处结束，允许 HTML 块内部包含空行；没有闭合标签时退回空行边界。
  for (let index = start; index < lines.length && index - start <= MAX_FALLBACK_LINES; index += 1) {
    if (close.test(lines[index])) return { end: index + 1, raw: lines.slice(start, index + 1).join("\n").trimEnd() };
  }
  let index = start;
  while (index < lines.length) {
    if (index > start && !lines[index].trim()) break;
    index += 1;
  }
  return { end: index, raw: lines.slice(start, index).join("\n").trimEnd() };
}

function stripHtmlText(value) {
  return sanitizeHtml(String(value || ""), { allowedTags: [], allowedAttributes: {} }).replace(/\s+/g, " ").trim();
}

function detailsFromHtml(raw) {
  const summary = raw.match(/<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i);
  const title = summary ? cleanTitle(stripHtmlText(summary[1])) : "详细信息";
  const opening = raw.match(/<details\b[^>]*>/i)?.[0] || "";
  const open = /(?:^|\s)open(?:\s|=|>)/i.test(opening);
  let body = raw;
  if (summary) body = body.replace(summary[0], "");
  body = body.replace(/^\s*<details\b[^>]*>/i, "").replace(/<\/details\s*>\s*$/i, "").trim();
  return detailsLines(body ? body.split("\n") : [], title, open);
}

function matchBlockTag(line) {
  const match = String(line || "").match(/^\s{0,3}<([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])/);
  if (!match) return null;
  const tag = match[1].toLowerCase();
  return BLOCK_TAGS.has(tag) ? tag : null;
}

function prepare(source, resolvers = {}) {
  const lines = String(source || "").replace(/\r\n?/g, "\n").split("\n");
  const output = [];
  const blocks = new Map();
  const warnings = [];
  const nonce = Math.random().toString(36).slice(2, 8);
  let blockIndex = 0;
  let fence = null;
  let index = 0;

  const addHtmlBlock = (raw, lineNumber) => {
    const safe = sanitizeFragment(raw, resolvers);
    if (!safe) {
      output.push(...fallbackLines(raw, "HTML 内容被安全策略移除", lineNumber, warnings));
      return;
    }
    const token = `${TOKEN_PREFIX}${nonce}${blockIndex}${TOKEN_SUFFIX}`;
    blockIndex += 1;
    blocks.set(token, `<div class="markdown-html">${safe}</div>`);
    output.push("", token, "");
  };

  while (index < lines.length) {
    const line = lines[index];
    if (fence) {
      output.push(line);
      if (fenceClose(line, fence)) fence = null;
      index += 1;
      continue;
    }
    const openingFence = fenceStart(line);
    if (openingFence) {
      fence = openingFence;
      output.push(line);
      index += 1;
      continue;
    }
    if (/^(?: {4}|\t)/.test(line)) {
      output.push(line);
      index += 1;
      continue;
    }
    if (/^\s{0,3}<!--/.test(line)) {
      let end = index;
      while (end < lines.length && !/-->/.test(lines[end])) end += 1;
      index = Math.min(end + 1, lines.length);
      continue;
    }
    const component = line.match(/^\s{0,3}<([A-Z][A-Za-z0-9.]*)(?=[\s/>])/);
    if (component) {
      const end = collectComponent(lines, index, component[1]);
      const raw = lines.slice(index, end).join("\n");
      if (component[1].toLowerCase() === "tabs") {
        const tabs = tabsFromComponent(raw);
        const converted = tabsToMarkdown(tabs);
        if (converted) {
          output.push("", ...converted, "");
          index = end;
          continue;
        }
      }
      output.push(...fallbackLines(raw, `组件 ${component[1]}`, index + 1, warnings));
      index = end;
      continue;
    }
    if (isMdxStatement(line)) {
      let end = index + 1;
      while (end < lines.length && lines[end].trim()) end += 1;
      output.push(...fallbackLines(lines.slice(index, end).join("\n"), "MDX/ESM 语句", index + 1, warnings));
      index = end;
      continue;
    }
    const container = line.match(/^\s{0,3}:::\s*([A-Za-z][\w-]*)(?:\s+(.*))?\s*$/);
    if (container) {
      const type = container[1].toLowerCase();
      if (type === "code-group") {
        output.push(line);
        index += 1;
        continue;
      }
      const collected = collectContainer(lines, index);
      const title = cleanTitle(container[2] || "");
      if (!collected.closed) {
        output.push(...fallbackLines(lines.slice(index, collected.end).join("\n"), `未闭合的 ::: ${type} 容器`, index + 1, warnings));
      } else if (type === "details") {
        output.push(...detailsLines(collected.content, title));
      } else if (type === "tabs") {
        const converted = tabsToMarkdown(tabsFromContainer(collected.content));
        if (converted) output.push("", ...converted, "");
        else output.push(...fallbackLines(lines.slice(index, collected.end).join("\n"), "无法识别的 ::: tabs 容器", index + 1, warnings));
      } else if (CALLOUT_TYPES[type]) {
        output.push(...calloutLines(collected.content, CALLOUT_TYPES[type], title));
      } else {
        output.push(...fallbackLines(lines.slice(index, collected.end).join("\n"), `::: ${type} 容器`, index + 1, warnings));
      }
      index = collected.end;
      continue;
    }
    const mkdocs = line.match(/^\s{0,3}!!!\s*([A-Za-z][\w-]*)(?:\s+"([^"]*)")?\s*$/);
    if (mkdocs) {
      const type = mkdocs[1].toLowerCase();
      const collected = collectMkDocs(lines, index);
      if (CALLOUT_TYPES[type]) output.push(...calloutLines(collected.content, CALLOUT_TYPES[type], cleanTitle(mkdocs[2] || "")));
      else output.push(...fallbackLines(lines.slice(index, collected.end).join("\n"), `!!! ${type} 提示`, index + 1, warnings));
      index = collected.end;
      continue;
    }
    const tag = matchBlockTag(line);
    if (tag) {
      const collected = collectHtmlBlock(lines, index, tag);
      if (UNSAFE_TAGS.has(tag)) {
        output.push(...fallbackLines(collected.raw, `不安全的 HTML 标签 ${tag}`, index + 1, warnings));
      } else if (tag === "details") {
        output.push(...detailsFromHtml(collected.raw));
      } else {
        addHtmlBlock(collected.raw, index + 1);
      }
      index = collected.end;
      continue;
    }
    output.push(line);
    index += 1;
  }

  return { markdown: output.join("\n"), blocks, warnings, nonce };
}

function restore(html, prepared) {
  let result = String(html || "");
  for (const [token, block] of prepared?.blocks || []) {
    // 使用函数回调返回原文，避免 HTML 中的 $$、$& 等被当作替换模板解析。
    result = result.replace(new RegExp(`<p>\\s*${token}\\s*</p>`, "g"), () => block);
    result = result.split(token).join(block);
  }
  return result;
}

function renderEntity(source, index) {
  const match = String(source || "").slice(index).match(/^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/);
  if (!match) return null;
  const decoded = decodeEntity(match[0]);
  if (!decoded || decoded === match[0]) return null;
  return { html: escapeHtml(decoded), nextIndex: index + match[0].length };
}

function renderEmoji(source, index) {
  const match = String(source || "").slice(index).match(/^:([A-Za-z0-9_+-]+):/);
  if (!match || !getEmoji) return null;
  const value = getEmoji(match[1]) || getEmoji(match[1].toLowerCase());
  if (!value || value === `:${match[1]}:`) return null;
  return { html: escapeHtml(value), nextIndex: index + match[0].length };
}

function inlineFallback(raw) {
  return {
    html: `<code class="markdown-compat-inline" title="此标签未自动转换">${escapeHtml(raw)}</code>`,
    nextIndex: raw.length
  };
}

function renderInlineHtml(source, index, resolvers = {}) {
  const rest = String(source || "").slice(index);
  if (rest.startsWith("<!--")) {
    const end = rest.indexOf("-->");
    return end >= 0 ? { html: "", nextIndex: index + end + 3 } : null;
  }
  const match = rest.match(/^<\/?([A-Za-z][A-Za-z0-9-]*)(?:\s+(?:"[^"]*"|'[^']*'|[^"'<>])*)?\s*\/?>/);
  if (!match) return null;
  const raw = match[0];
  const tag = match[1].toLowerCase();
  const closing = raw.startsWith("</");
  const nextIndex = index + raw.length;
  if (tag === "a" && resolvers.allowLinks === false) return null;
  if (closing) {
    if (ALLOWED_TAG_SET.has(tag)) return { html: `</${tag}>`, nextIndex };
    return { ...inlineFallback(raw), nextIndex };
  }
  if (!ALLOWED_TAG_SET.has(tag) || UNSAFE_TAGS.has(tag)) return { ...inlineFallback(raw), nextIndex };
  const selfClosing = /\/>$/.test(raw) || VOID_TAGS.has(tag);
  const fragment = selfClosing ? raw : `${raw}</${tag}>`;
  let html = sanitizeFragment(fragment, resolvers);
  if (!selfClosing && html.toLowerCase().endsWith(`</${tag}>`)) html = html.slice(0, -`</${tag}>`.length);
  if (!html) return { ...inlineFallback(raw), nextIndex };
  return { html, nextIndex };
}

module.exports = {
  prepare,
  restore,
  renderEntity,
  renderEmoji,
  renderInlineHtml,
  sanitizeFragment,
  normalizeDocHref
};
