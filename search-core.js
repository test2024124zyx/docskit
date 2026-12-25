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
  // 结果排序复用同一排序器；每次 localeCompare 都会重新创建 ICU 排序器。
  const resultCollator = typeof Intl !== "undefined" && typeof Intl.Collator === "function" ? new Intl.Collator("zh-CN") : null;
  function compareResults(left, right) {
    const byPartial = Number(left.partial) - Number(right.partial);
    if (byPartial) return byPartial;
    // 与链式 || 保持一致：得分相同或不可比较时继续按标题、路径排序。
    const byScore = right.score - left.score;
    if (byScore) return byScore;
    if (resultCollator) return resultCollator.compare(left.title, right.title) || resultCollator.compare(left.path, right.path);
    return left.title.localeCompare(right.title, "zh-CN") || left.path.localeCompare(right.path);
  }
  const termStatsCache = new WeakMap();
  // 搜索索引按文档数组弱引用缓存；索引替换后旧结构可被垃圾回收。
  const searchIndexCache = new WeakMap();
  // 空文档数组复用同一引用，避免每次查询都为 WeakMap 创建新键。
  const EMPTY_DOCUMENTS = [];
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

  // 搜索索引：以文档数组为键，预计算归一化视图、章节视图、词频和倒排文档频率。
  // 查询阶段不再做归一化或分词；冷启动成本转移到首屏响应后的分片预热。
  const SEARCH_INDEX_BATCH_SIZE = 150;
  const scheduleIndexTask = typeof setImmediate === "function"
    ? (callback) => setImmediate(callback)
    : (callback) => setTimeout(callback, 0);

  // 记录构建索引时依赖的文档字段，任何一处被替换都需要重建索引。
  function indexChecks(document) {
    return {
      title: document.title,
      path: document.path,
      description: document.description,
      searchText: document.searchText,
      plainBody: document.plainBody,
      sections: document.sections,
      termCounts: document.termCounts,
      termLength: document.termLength,
      hidden: document.hidden
    };
  }

  function checksMatch(check, document) {
    return check.title === document.title
      && check.path === document.path
      && check.description === document.description
      && check.searchText === document.searchText
      && check.plainBody === document.plainBody
      && check.sections === document.sections
      && check.termCounts === document.termCounts
      && check.termLength === document.termLength
      && check.hidden === document.hidden;
  }

  function sectionViews(document, description) {
    if (!document.sections?.length) {
      // 兼容没有章节索引的历史文档：整篇正文作为唯一章节。
      const section = { id: "", title: "", text: document.plainBody || description, code: "" };
      return [{ section, heading: "", text: normalizeSearchText(document.plainBody || document.description), code: "" }];
    }
    return document.sections.map((section) => ({
      section,
      heading: normalizeSearchText(section.title),
      text: normalizeSearchText(section.text),
      code: normalizeSearchText(section.code)
    }));
  }

  function createSearchIndexShell(documents) {
    const length = documents ? documents.length : 0;
    return {
      documents,
      length,
      built: 0,
      ready: false,
      promise: null,
      views: new Array(length),
      sections: new Array(length),
      termStats: new Array(length),
      checks: new Array(length),
      df: new Map(),
      totalDocs: 0,
      totalLength: 0,
      stats: null
    };
  }

  function buildSearchIndexEntry(index, position) {
    const document = index.documents[position];
    index.checks[position] = indexChecks(document);
    if (document.hidden) {
      index.views[position] = null;
      index.sections[position] = null;
      index.termStats[position] = null;
      return;
    }
    const title = normalizeSearchText(document.title);
    const path = normalizeSearchText(document.path);
    const description = normalizeSearchText(document.description);
    const stats = ensureTermStats(document);
    index.views[position] = { title, path, description };
    // 章节视图按需构建：预热只准备倒排统计与基础视图，未命中的文档不做正文归一化。
    index.sections[position] = undefined;
    index.termStats[position] = stats;
    index.totalDocs += 1;
    index.totalLength += stats.length;
    // 直接遍历键聚合倒排文档频率，BM25 查询时无需再扫描全部文档。
    for (const term in stats.counts) index.df.set(term, (index.df.get(term) || 0) + 1);
  }

  // 章节归一化只在文档首次命中时执行，并保留在索引中供后续查询复用。
  function ensureSectionViews(index, position, document) {
    const cached = index.sections[position];
    if (cached !== undefined) return cached;
    const sections = sectionViews(document, index.views[position].description);
    index.sections[position] = sections;
    return sections;
  }

  function buildSearchIndexRange(index, end) {
    while (index.built < end) {
      buildSearchIndexEntry(index, index.built);
      index.built += 1;
    }
  }

  function finalizeSearchIndex(index) {
    index.stats = {
      df: index.df,
      totalDocs: index.totalDocs,
      avgLength: index.totalDocs ? index.totalLength / index.totalDocs : 0
    };
    index.ready = true;
    return index;
  }

  function searchIndexMatches(index, documents) {
    if (!index || index.documents !== documents || index.length !== (documents ? documents.length : 0)) return false;
    // 预热中的索引只校验已构建部分；未构建条目会在后续批次或同步补完时读取最新字段。
    const checked = Math.min(index.built, index.length);
    for (let position = 0; position < checked; position += 1) {
      const check = index.checks[position];
      if (!check || !checksMatch(check, documents[position])) return false;
    }
    return true;
  }

  function createSearchIndex(documents) {
    const index = createSearchIndexShell(documents);
    buildSearchIndexRange(index, index.length);
    return finalizeSearchIndex(index);
  }

  function getSearchIndex(documents) {
    const cached = searchIndexCache.get(documents);
    if (cached && searchIndexMatches(cached, documents)) {
      // 预热可能仍在分批构建；同步补完剩余部分，保证查询立即可用。
      if (!cached.ready) buildSearchIndexRange(cached, cached.length);
      return cached.ready ? cached : finalizeSearchIndex(cached);
    }
    const index = createSearchIndex(documents);
    searchIndexCache.set(documents, index);
    return index;
  }

  // 分片预热搜索索引：每批让出事件循环，避免阻塞首屏渲染与其他请求。
  // 返回的 Promise 可被搜索请求等待；提前同步完成构建时，后续批次自动结束。
  function warmSearchIndex(documents) {
    const cached = searchIndexCache.get(documents);
    if (cached && searchIndexMatches(cached, documents)) {
      if (cached.ready) return Promise.resolve(cached);
      if (cached.promise) return cached.promise;
    }
    const index = cached && searchIndexMatches(cached, documents) ? cached : createSearchIndexShell(documents);
    searchIndexCache.set(documents, index);
    index.promise = (async () => {
      while (!index.ready) {
        buildSearchIndexRange(index, Math.min(index.built + SEARCH_INDEX_BATCH_SIZE, index.length));
        if (index.built >= index.length) {
          finalizeSearchIndex(index);
          break;
        }
        await new Promise((resolve) => scheduleIndexTask(resolve));
      }
      return index;
    })().catch((error) => {
      // 构建失败时移除半成品，下一次查询或预热会重新构建。
      if (searchIndexCache.get(documents) === index) searchIndexCache.delete(documents);
      throw error;
    });
    return index.promise;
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

  // 将原始文本按 NFKC 归一化并记录每个归一化字符对应的原始 UTF-16 区间，保证摘要与高亮不偏位。
  function buildNormalizedTextMap(source) {
    const text = String(source || "");
    let normalized = "";
    const starts = [];
    const ends = [];
    let index = 0;
    while (index < text.length) {
      const start = index;
      const code = text.codePointAt(index);
      let end = index + (code > 0xffff ? 2 : 1);
      if (/\s/.test(text[start])) {
        while (end < text.length && /\s/.test(text[end])) end += 1;
        normalized += " ";
        starts.push(start);
        ends.push(end);
        index = end;
        continue;
      }
      while (end < text.length) {
        const nextCode = text.codePointAt(end);
        const nextChar = String.fromCodePoint(nextCode);
        if (!/\p{M}/u.test(nextChar)) break;
        end += nextCode > 0xffff ? 2 : 1;
      }
      const mapped = text.slice(start, end).normalize("NFKC").toLocaleLowerCase();
      for (let cursor = 0; cursor < mapped.length; cursor += 1) {
        normalized += mapped[cursor];
        starts.push(start);
        ends.push(end);
      }
      index = end;
    }
    return { normalized, starts, ends };
  }

  function findNormalizedMatches(source, terms) {
    const text = String(source || "");
    const normalizedTerms = [...new Set((terms || []).map((term) => normalizeSearchText(term)).filter(Boolean))];
    if (!text || !normalizedTerms.length) return [];
    const { normalized, starts, ends } = buildNormalizedTextMap(text);
    const spans = [];
    let offset = 0;
    while (offset < normalized.length) {
      let best = null;
      for (const term of normalizedTerms) {
        const matchIndex = normalized.indexOf(term, offset);
        if (matchIndex < 0) continue;
        if (!best || matchIndex < best.index || (matchIndex === best.index && term.length > best.length)) {
          best = { index: matchIndex, length: term.length };
        }
      }
      if (!best) break;
      const origStart = starts[best.index];
      const origEnd = ends[best.index + best.length - 1];
      if (Number.isInteger(origStart) && Number.isInteger(origEnd) && origEnd > origStart) {
        const previous = spans[spans.length - 1];
        if (previous && origStart < previous.end) previous.end = Math.max(previous.end, origEnd);
        else spans.push({ start: origStart, end: origEnd });
      }
      offset = best.index + best.length;
    }
    return spans;
  }

  function clampCodePointStart(text, index) {
    if (index <= 0 || index >= text.length) return Math.max(0, Math.min(text.length, index));
    const code = text.charCodeAt(index);
    return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index;
  }

  function clampCodePointEnd(text, index) {
    if (index <= 0 || index >= text.length) return Math.max(0, Math.min(text.length, index));
    const prev = text.charCodeAt(index - 1);
    return prev >= 0xd800 && prev <= 0xdbff ? index + 1 : index;
  }

  function snippet(value, terms) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    const matches = findNormalizedMatches(text, terms);
    const first = matches[0];
    const anchor = first ? first.start : 0;
    const start = clampCodePointStart(text, Math.max(0, anchor - SNIPPET_CONTEXT));
    const targetEnd = first ? Math.max(start + SNIPPET_LENGTH, first.end) : start + SNIPPET_LENGTH;
    const end = clampCodePointEnd(text, Math.min(text.length, targetEnd));
    return `${start ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
  }

  function searchDocumentsPage(documents, query, options = {}) {
    const normalized = normalizeSearchText(query);
    if (!normalized || normalized.length > MAX_QUERY_LENGTH) return { total: 0, results: [] };
    const terms = tokenizeQuery(normalized);
    if (!terms.length) return { total: 0, results: [] };
    const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : DEFAULT_LIMIT;
    const offset = Number.isSafeInteger(options.offset) && options.offset > 0 ? options.offset : 0;
    const dir = normalizeSearchText(options.dir || "").replace(/\/+$/, "");
    const groups = synonymGroups(options.synonyms);
    const entries = expandTerms(terms, groups);
    const list = documents || EMPTY_DOCUMENTS;
    // 查询直接使用预计算索引：归一化、章节和词频都不在请求路径上重复计算。
    const index = getSearchIndex(list);
    const globalStats = index.stats;
    const results = [];
    for (let position = 0; position < index.length; position += 1) {
      const document = list[position];
      const view = index.views[position];
      if (!view) continue;
      if (dir && view.path !== dir && !view.path.startsWith(`${dir}/`)) continue;
      const stats = index.termStats[position];
      const fullText = `${view.title}\n${view.path}\n${view.description}\n${document.searchText || ""}`;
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
      baseScore += (view.title.includes(normalized) ? TITLE_WEIGHT : 0) + (view.path.includes(normalized) ? PATH_WEIGHT : 0);
      for (const term of matchedOriginals) {
        baseScore += (view.title.includes(term) ? 20 : 0) + (view.path.includes(term) ? 10 : 0);
      }
      const sections = ensureSectionViews(index, position, document);
      let best = null;
      for (const entry of sections) {
        const sectionScore = hitEntries.reduce((score, item) => score + (entry.heading.includes(item.term) ? SECTION_WEIGHT : 0) + (entry.text.includes(item.term) ? PROSE_WEIGHT : 0) + (entry.code.includes(item.term) ? CODE_WEIGHT : 0), 0);
        if (!best || sectionScore > best.score) best = { section: entry.section, score: sectionScore };
      }
      const section = best.section;
      const content = [section.text, section.code].filter(Boolean).join("\n") || document.plainBody || view.description;
      results.push({
        path: document.path,
        title: document.title,
        description: document.description,
        // 摘要只为最终分页结果生成，避免为大量未展示的命中文档扫描全文。
        content,
        hitTerms: Array.from(hitTerms),
        score: baseScore + best.score - (partial ? PARTIAL_PENALTY : 0),
        hash: best.score > 0 && section.id ? `#${section.id}` : "",
        sectionTitle: best.score > 0 ? section.title || "" : "",
        partial,
        icon: document.icon,
        iconColor: document.iconColor,
        iconColors: document.iconColors
      });
    }
    const sorted = results.sort(compareResults);
    return {
      total: sorted.length,
      results: sorted
        .slice(offset, offset + limit)
        .map((result) => ({
          path: result.path,
          title: result.title,
          description: result.description,
          snippet: snippet(result.content, result.hitTerms),
          score: result.score,
          hash: result.hash,
          sectionTitle: result.sectionTitle,
          partial: result.partial,
          icon: result.icon,
          iconColor: result.iconColor,
          iconColors: result.iconColors
        }))
    };
  }

  function searchDocuments(documents, query, options = {}) {
    return searchDocumentsPage(documents, query, options).results;
  }

  return { searchDocuments, searchDocumentsPage, warmSearchIndex, createSearchIndex, snippet, findNormalizedMatches, normalizeSearchText, tokenizeQuery, tokenizeText, countTerms, MAX_QUERY_LENGTH };
});
