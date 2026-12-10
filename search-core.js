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
  const MAX_EXPANDED_TERMS = 40;
  const BM25_K1 = 1.2;
  const BM25_B = 0.75;
  const termStatsCache = new WeakMap();
  const documentStatsCache = new WeakMap();
  let wordSegmenter;
  let wordSegmenterReady = false;

  // 分词器创建成本较高，索引和查询共用同一实例；不支持 Intl.Segmenter 时回退到分隔符分词。
  function getWordSegmenter() {
    if (wordSegmenterReady) return wordSegmenter;
    wordSegmenterReady = true;
    try {
      wordSegmenter = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter("zh", { granularity: "word" })
        : null;
    } catch { wordSegmenter = null; }
    return wordSegmenter;
  }

  // NFKC 统一全角/半角，小写和空白归一保证查询与索引使用同一形态。
  function normalizeSearchText(value) {
    return String(value ?? "").normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
  }

  function fallbackTokens(text) {
    return text.split(/[\s，。！？；：、,.!?;:'"“”‘’（）()【】[\]{}<>《》…·]+/).filter(Boolean);
  }

  function segmentText(value) {
    const normalized = normalizeSearchText(value);
    if (!normalized) return [];
    let tokens = [];
    try {
      const segmenter = getWordSegmenter();
      if (segmenter) {
        tokens = Array.from(segmenter.segment(normalized), (item) => item.isWordLike ? item.segment : "").filter(Boolean);
      }
    } catch { tokens = []; }
    if (!tokens.length) tokens = fallbackTokens(normalized);
    return tokens.map((token) => token.trim()).filter((token) => token && /[\p{L}\p{N}_-]/u.test(token));
  }

  // 查询词去重并限制数量，保留原始顺序。
  function tokenizeQuery(query) {
    const normalized = normalizeSearchText(query);
    if (!normalized) return [];
    return [...new Set(segmentText(normalized))].slice(0, MAX_TERMS);
  }

  // 索引文本返回所有词项（包含重复），用于词频统计。
  function tokenizeText(value) {
    return segmentText(value);
  }

  function countTerms(value) {
    const counts = Object.create(null);
    for (const token of tokenizeText(value)) counts[token] = (counts[token] || 0) + 1;
    return counts;
  }

  function ensureTermStats(document) {
    if (termStatsCache.has(document)) return termStatsCache.get(document);
    let counts = document.termCounts;
    let length = Number(document.termLength);
    if (!counts || typeof counts !== "object" || !Number.isFinite(length)) {
      counts = countTerms(document.searchText || `${document.title || ""}\n${document.description || ""}`);
      length = Object.values(counts).reduce((sum, count) => sum + count, 0);
    }
    const stats = { counts, length };
    termStatsCache.set(document, stats);
    return stats;
  }

  // 文档频率和平均长度用于 BM25；按文档数组缓存，索引更新后自动失效。
  function documentStats(documents) {
    if (documentStatsCache.has(documents)) return documentStatsCache.get(documents);
    const df = new Map();
    let totalDocs = 0;
    let totalLength = 0;
    for (const document of documents || []) {
      if (document.hidden) continue;
      const stats = ensureTermStats(document);
      totalDocs += 1;
      totalLength += stats.length;
      for (const term of Object.keys(stats.counts)) df.set(term, (df.get(term) || 0) + 1);
    }
    const stats = { df, totalDocs, avgLength: totalDocs ? totalLength / totalDocs : 0 };
    documentStatsCache.set(documents, stats);
    return stats;
  }

  // 同义词双向展开：键和值命中同一组，扩展词权重低于原始词。
  // 多词 synonyms 同时按完整短语和分词结果建立关联，兼容中文分词后的查询。
  function synonymGroups(synonyms) {
    const groups = new Map();
    for (const [rawKey, rawValues] of Object.entries(synonyms || {})) {
      const group = new Set();
      const addGroup = (text) => {
        const normalizedValue = normalizeSearchText(text);
        if (!normalizedValue) return;
        group.add(normalizedValue);
        for (const token of segmentText(normalizedValue)) group.add(token);
      };
      addGroup(rawKey);
      for (const value of Array.isArray(rawValues) ? rawValues : []) addGroup(value);
      for (const term of group) {
        if (!groups.has(term)) groups.set(term, new Set());
        for (const other of group) groups.get(term).add(other);
      }
    }
    return groups;
  }

  function expandTerms(terms, groups) {
    const entries = [];
    const seen = new Set();
    for (const term of terms) {
      const candidates = [[term, 1], ...Array.from(groups.get(term) || []).filter((item) => item !== term).map((item) => [item, 0.6])];
      for (const [candidate, weight] of candidates) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        entries.push({ term: candidate, original: term, weight });
      }
    }
    return entries.slice(0, MAX_EXPANDED_TERMS);
  }

  function bm25Score(entries, stats, globalStats) {
    const totalDocs = globalStats.totalDocs || 1;
    const averageLength = globalStats.avgLength || 1;
    const documentLength = stats.length || 0;
    let score = 0;
    for (const entry of entries) {
      const frequency = stats.counts[entry.term] || 0;
      if (!frequency) continue;
      const documentFrequency = globalStats.df.get(entry.term) || 0;
      const idf = Math.log(1 + (totalDocs - documentFrequency + 0.5) / (documentFrequency + 0.5));
      score += idf * (frequency * (BM25_K1 + 1)) / (frequency + BM25_K1 * (1 - BM25_B + BM25_B * (documentLength / averageLength))) * entry.weight;
    }
    return score;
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
    const dir = normalizeSearchText(options.dir || "").replace(/\/+$/, "");
    const groups = synonymGroups(options.synonyms);
    const entries = expandTerms(terms, groups);
    const globalStats = documentStats(documents);
    const results = [];
    for (const document of documents || []) {
      if (document.hidden) continue;
      const path = normalizeSearchText(document.path);
      if (dir && path !== dir && !path.startsWith(`${dir}/`)) continue;
      const title = normalizeSearchText(document.title);
      const description = normalizeSearchText(document.description);
      const stats = ensureTermStats(document);
      const fullText = `${title}\n${path}\n${description}\n${document.searchText || ""}`;
      const hitEntries = entries.filter((entry) => (stats.counts[entry.term] || 0) > 0 || fullText.includes(entry.term));
      if (!hitEntries.length) continue;
      const hitTerms = new Set(hitEntries.map((entry) => entry.term));
      // 覆盖判断按同义词分组进行，避免候选词去重后丢失其他原始查询词。
      const matchedOriginals = terms.filter((term) => {
        const candidates = groups.get(term);
        return candidates ? Array.from(candidates).some((candidate) => hitTerms.has(candidate)) : hitTerms.has(term);
      });
      if (!matchedOriginals.length) continue;
      // 多词查询至少命中一半原始词，避免单个常见词造成大量噪声。
      if (terms.length > 1 && matchedOriginals.length / terms.length < 0.5) continue;
      const partial = matchedOriginals.length < terms.length;
      const phraseHit = fullText.includes(normalized);
      let baseScore = bm25Score(hitEntries, stats, globalStats);
      baseScore += phraseHit ? PHRASE_BONUS : 0;
      baseScore += (title.includes(normalized) ? TITLE_WEIGHT : 0) + (path.includes(normalized) ? PATH_WEIGHT : 0);
      for (const term of matchedOriginals) {
        baseScore += (title.includes(term) ? 20 : 0) + (path.includes(term) ? 10 : 0);
      }
      const sections = document.sections?.length ? document.sections : [{ id: "", title: "", text: document.plainBody || description, code: "" }];
      let best = null;
      for (const section of sections) {
        const heading = normalizeSearchText(section.title);
        const text = normalizeSearchText(section.text);
        const code = normalizeSearchText(section.code);
        const sectionScore = hitEntries.reduce((score, entry) => score + (heading.includes(entry.term) ? SECTION_WEIGHT : 0) + (text.includes(entry.term) ? PROSE_WEIGHT : 0) + (code.includes(entry.term) ? CODE_WEIGHT : 0), 0);
        if (!best || sectionScore > best.score) best = { section, score: sectionScore };
      }
      const section = best.section;
      const content = [section.text, section.code].filter(Boolean).join("\n") || document.plainBody || description;
      results.push({
        path: document.path,
        title: document.title,
        description: document.description,
        snippet: snippet(content, Array.from(hitTerms)),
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

  return { searchDocuments, snippet, normalizeSearchText, tokenizeQuery, tokenizeText, countTerms, MAX_QUERY_LENGTH };
});
