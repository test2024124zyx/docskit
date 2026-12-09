(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitSearch = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const DEFAULT_LIMIT = 30;
  const MAX_QUERY_LENGTH = 200;
  const SNIPPET_LENGTH = 180;
  const SNIPPET_CONTEXT = 54;
  const TITLE_WEIGHT = 80;
  const PATH_WEIGHT = 45;
  const SECTION_WEIGHT = 30;
  const PROSE_WEIGHT = 4;
  const CODE_WEIGHT = 2;
  const PHRASE_BONUS = 25;
  const PARTIAL_PENALTY = 15;
  const MAX_TERMS = 20;

  // NFKC 统一全角/半角，小写和空白归一保证查询与索引使用同一形态。
  function normalizeSearchText(value) {
    return String(value ?? "").normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
  }

  function fallbackTokens(text) {
    return text.split(/[\s，。！？；：、,.!?;:'"“”‘’（）()【】[\]{}<>《》…·]+/).filter(Boolean);
  }

  // 使用内置分词器切分中文查询；不可用时回退到标点/空白切分。
  function tokenizeQuery(query) {
    const normalized = normalizeSearchText(query);
    if (!normalized) return [];
    let tokens = [];
    try {
      if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
        const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
        tokens = Array.from(segmenter.segment(normalized), (item) => item.isWordLike ? item.segment : "").filter(Boolean);
      }
    } catch { tokens = []; }
    if (!tokens.length) tokens = fallbackTokens(normalized);
    return [...new Set(tokens.map((token) => token.trim()).filter((token) => token && /[\p{L}\p{N}_-]/u.test(token)))].slice(0, MAX_TERMS);
  }

  function snippet(value, terms) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    const lower = text.toLocaleLowerCase();
    const hits = terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0);
    const start = Math.max(0, (hits.length ? Math.min(...hits) : 0) - SNIPPET_CONTEXT);
    const end = Math.min(text.length, start + SNIPPET_LENGTH);
    return `${start ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
  }

  function searchDocuments(documents, query, options = {}) {
    const normalized = normalizeSearchText(query);
    if (!normalized || normalized.length > MAX_QUERY_LENGTH) return [];
    const terms = tokenizeQuery(normalized);
    if (!terms.length) return [];
    const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : DEFAULT_LIMIT;
    const offset = Number.isSafeInteger(options.offset) && options.offset > 0 ? options.offset : 0;
    const results = [];
    for (const document of documents || []) {
      if (document.hidden) continue;
      const title = normalizeSearchText(document.title);
      const path = normalizeSearchText(document.path);
      const description = normalizeSearchText(document.description);
      const body = document.searchText || normalizeSearchText(document.plainBody || "");
      const fullText = `${title}\n${path}\n${description}\n${body}`;
      const matched = terms.filter((term) => fullText.includes(term));
      if (!matched.length) continue;
      // 多词查询至少命中一半，避免单个常见字造成大量噪声。
      if (terms.length > 1 && matched.length / terms.length < 0.5) continue;
      const partial = matched.length < terms.length;
      const phraseHit = fullText.includes(normalized);
      let baseScore = phraseHit ? PHRASE_BONUS : 0;
      baseScore += (title.includes(normalized) ? TITLE_WEIGHT : 0) + (path.includes(normalized) ? PATH_WEIGHT : 0);
      for (const term of matched) {
        baseScore += (title.includes(term) ? 20 : 0) + (path.includes(term) ? 10 : 0);
      }
      const sections = document.sections?.length ? document.sections : [{ id: "", title: "", text: document.plainBody || description, code: "" }];
      let best = null;
      for (const section of sections) {
        const heading = normalizeSearchText(section.title);
        const text = normalizeSearchText(section.text);
        const code = normalizeSearchText(section.code);
        const sectionScore = matched.reduce((score, term) => score + (heading.includes(term) ? SECTION_WEIGHT : 0) + (text.includes(term) ? PROSE_WEIGHT : 0) + (code.includes(term) ? CODE_WEIGHT : 0), 0);
        if (!best || sectionScore > best.score) best = { section, score: sectionScore };
      }
      const section = best.section;
      const content = [section.text, section.code].filter(Boolean).join("\n") || document.plainBody || description;
      results.push({
        path: document.path,
        title: document.title,
        description: document.description,
        snippet: snippet(content, matched),
        score: baseScore + best.score - (partial ? PARTIAL_PENALTY : 0),
        hash: best.score > 0 && section.id ? `#${section.id}` : "",
        sectionTitle: best.score > 0 ? section.title || "" : "",
        partial,
        icon: document.icon,
        iconColor: document.iconColor,
        iconColors: document.iconColors
      });
    }
    return results
      .sort((left, right) => Number(left.partial) - Number(right.partial) || right.score - left.score || left.title.localeCompare(right.title, "zh-CN") || left.path.localeCompare(right.path))
      .slice(offset, offset + limit);
  }

  return { searchDocuments, snippet, normalizeSearchText, tokenizeQuery, MAX_QUERY_LENGTH };
});
