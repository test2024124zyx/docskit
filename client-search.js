(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  else root.DocsKitSearchUI = factory;
})(typeof window === "undefined" ? globalThis : window, function createSearch(context) {
  const { state, window, document, docUrl, iconSvg, escapeHtml, requestJson, staticBuildData, staticUrl, runtimeUrl, createAbortController, loadDocument, beforeOpen } = context;
  const modal = document.querySelector(".search-modal");
  const input = document.querySelector("#search-input");
  const results = document.querySelector("#search-results");
  const status = document.querySelector("#search-status");
  const SEARCH_DELAY_MS = 180;
  const SEARCH_LIMIT = 30;
  const RECENT_SEARCH_KEY = "docskit-search-recent";
  const MAX_RECENT_SEARCHES = 6;
  const searchCore = window.DocsKitSearch || (typeof require === "function" ? require("./search-core.js") : null);
  let currentQuery = "";
  let phase = "idle";
  let focusTimer;
  let searchHasMore = false;
  let moreButton = null;
  let currentDir = "";
  let filters = null;

  function moreControl() {
    if (moreButton) return moreButton;
    moreButton = document.createElement("button");
    moreButton.type = "button";
    moreButton.className = "search-more";
    moreButton.textContent = "加载更多结果";
    moreButton.addEventListener("click", loadMore);
    results.after(moreButton);
    return moreButton;
  }

  function setMoreVisible(visible) {
    moreControl().hidden = !visible;
  }

  function readRecentSearches() {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(RECENT_SEARCH_KEY) || "[]");
      return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string" && item) : [];
    } catch { return []; }
  }

  function rememberSearch(query) {
    const value = String(query || "").trim();
    if (!value) return;
    try {
      const next = [value, ...readRecentSearches().filter((item) => item !== value)].slice(0, MAX_RECENT_SEARCHES);
      window.localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next));
    } catch { /* 隐私模式或配额不足时忽略 */ }
  }

  function ensureFilters() {
    if (filters) return filters;
    filters = document.createElement("div");
    filters.className = "search-filters";
    filters.hidden = true;
    document.querySelector(".search-input-wrap").after(filters);
    return filters;
  }

  function renderDirectoryFilters() {
    const container = ensureFilters();
    const directories = (state.tree || []).filter((node) => node.type === "directory");
    container.replaceChildren();
    container.hidden = directories.length === 0;
    if (!directories.length) return;
    for (const directory of [{ path: "", title: "全部" }, ...directories]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "search-filter";
      button.textContent = directory.title || directory.path;
      button.classList.toggle("is-active", currentDir === directory.path);
      button.setAttribute("aria-pressed", String(currentDir === directory.path));
      button.addEventListener("click", () => {
        if (currentDir === directory.path) return;
        currentDir = directory.path;
        renderDirectoryFilters();
        if (currentQuery) runSearch(currentQuery);
        else renderRecentSearches();
      });
      container.append(button);
    }
  }

  function renderRecentSearches() {
    results.innerHTML = "";
    setMoreVisible(false);
    const recent = readRecentSearches();
    const wrap = document.createElement("div");
    wrap.className = "search-suggestions";
    const hint = document.createElement("p");
    hint.className = "search-suggestions__hint";
    hint.textContent = recent.length ? "最近搜索" : "输入关键词，搜索全部 Markdown 文档";
    wrap.append(hint);
    if (recent.length) {
      const list = document.createElement("div");
      list.className = "search-suggestions__list";
      for (const query of recent) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "search-suggestion";
        button.textContent = query;
        button.addEventListener("click", () => {
          input.value = query;
          currentQuery = query;
          runSearch(query);
        });
        list.append(button);
      }
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "search-suggestion search-suggestion--clear";
      clear.textContent = "清除记录";
      clear.addEventListener("click", () => {
        try { window.localStorage.removeItem(RECENT_SEARCH_KEY); } catch { /* 忽略 */ }
        renderRecentSearches();
      });
      list.append(clear);
      wrap.append(list);
    }
    results.append(wrap);
  }

  function renderEmptySearch() {
    results.innerHTML = "";
    setMoreVisible(false);
    const empty = document.createElement("div");
    empty.className = "search-empty";
    const message = document.createElement("p");
    message.textContent = "没有找到相关内容，试试其他关键词";
    empty.append(message);
    const terms = searchCore?.tokenizeQuery ? searchCore.tokenizeQuery(currentQuery) : [];
    if (terms.length > 1) {
      const suggest = document.createElement("button");
      suggest.type = "button";
      suggest.className = "search-suggestion";
      suggest.textContent = `只搜索「${terms[0]}」`;
      suggest.addEventListener("click", () => {
        input.value = terms[0];
        currentQuery = terms[0];
        runSearch(terms[0]);
      });
      empty.append(suggest);
    }
    if (currentDir) {
      const clearDir = document.createElement("button");
      clearDir.type = "button";
      clearDir.className = "search-suggestion search-suggestion--clear";
      clearDir.textContent = "清除目录筛选";
      clearDir.addEventListener("click", () => {
        currentDir = "";
        renderDirectoryFilters();
        runSearch(currentQuery);
      });
      empty.append(clearDir);
    }
    results.append(empty);
    announce("没有找到相关内容");
  }

  function announce(message) {
    if (status) status.textContent = message;
  }

  function clearSelection(nextPhase) {
    phase = nextPhase;
    state.searchResults = [];
    state.selectedSearchIndex = 0;
    input.removeAttribute("aria-activedescendant");
    results.setAttribute("aria-busy", String(nextPhase === "loading"));
  }

  function cancelSearch() {
    window.clearTimeout(state.searchTimer);
    state.searchTimer = null;
    state.searchRequestId += 1;
    if (state.searchAbortController) state.searchAbortController.abort();
    state.searchAbortController = null;
  }

  function openSearch() {
    if (modal.classList.contains("is-open")) { input.focus(); return; }
    beforeOpen?.();
    cancelSearch();
    state.searchPreviousFocus = document.activeElement;
    modal.classList.add("is-open");
    modal.setAttribute("aria-hidden", "false");
    document.body.classList.add("is-modal-open");
    document.querySelector(".app-shell").setAttribute("inert", "");
    input.setAttribute("aria-expanded", "true");
    input.value = currentQuery = "";
    currentDir = "";
    clearSelection("idle");
    searchHasMore = false;
    renderDirectoryFilters();
    renderRecentSearches();
    announce("输入关键词搜索文档");
    focusTimer = window.setTimeout(() => input.focus(), 20);
  }

  function closeSearch() {
    window.clearTimeout(focusTimer);
    cancelSearch();
    clearSelection("idle");
    searchHasMore = false;
    setMoreVisible(false);
    modal.classList.remove("is-open");
    modal.setAttribute("aria-hidden", "true");
    input.setAttribute("aria-expanded", "false");
    document.body.classList.remove("is-modal-open");
    document.querySelector(".app-shell").removeAttribute("inert");
    const previous = state.searchPreviousFocus;
    state.searchPreviousFocus = null;
    if (previous && document.contains(previous) && !previous.closest("[inert]")) previous.focus();
  }

  function syncSelection(scroll) {
    const options = Array.from(results.querySelectorAll('[role="option"]'));
    options.forEach((option, index) => {
      const selected = index === state.selectedSearchIndex;
      option.classList.toggle("is-selected", selected);
      option.setAttribute("aria-selected", String(selected));
    });
    const selected = options[state.selectedSearchIndex];
    if (!selected) return;
    input.setAttribute("aria-activedescendant", selected.id);
    if (scroll && typeof selected.scrollIntoView === "function") selected.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function renderSearchResults({ hasMore = false } = {}) {
    const items = state.searchResults;
    results.innerHTML = "";
    if (!items.length) {
      renderEmptySearch();
      return;
    }
    items.forEach((result, index) => {
      const item = document.createElement("a");
      item.id = `search-option-${state.searchRequestId}-${index}`;
      item.className = "search-result";
      item.setAttribute("role", "option");
      item.tabIndex = -1;
      item.href = docUrl(result.path, result.hash);
      item.dataset.docPath = result.path;
      if (result.iconColor) item.style.setProperty("--nav-icon-color", result.iconColor);
      item.innerHTML = iconSvg(result.icon, "search-result__icon", result.iconColors);
      const copy = document.createElement("span");
      copy.className = "search-result__copy";
      // 文档一级标题常与页面同名，只为不同章节补充定位信息。
      const title = result.sectionTitle && result.sectionTitle !== result.title ? `${result.title} · ${result.sectionTitle}` : result.title;
      for (const [tag, value] of [["strong", title], ["small", result.path], ["em", result.snippet || result.description || ""]]) {
        const text = document.createElement(tag);
        appendHighlightedText(text, String(value || ""));
        copy.appendChild(text);
      }
      if (result.partial) {
        const badge = document.createElement("span");
        badge.className = "search-result__partial";
        badge.textContent = "部分匹配";
        copy.appendChild(badge);
      }
      item.appendChild(copy);
      item.insertAdjacentHTML("beforeend", iconSvg("chevron-right", "search-result__arrow"));
      results.appendChild(item);
    });
    setMoreVisible(hasMore);
    syncSelection(false);
    announce(`找到 ${items.length} 条结果${hasMore ? "，可加载更多" : ""}，使用上下方向键选择`);
  }

  function appendHighlightedText(element, text) {
    // 只通过文本节点及 mark 创建高亮，查询内容不能进入 HTML 模板；与搜索共用 NFKC 归一化定位。
    const terms = searchCore?.tokenizeQuery
      ? searchCore.tokenizeQuery(currentQuery)
      : currentQuery.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) {
      element.appendChild(document.createTextNode(text));
      return;
    }
    if (typeof searchCore?.findNormalizedMatches === "function") {
      const spans = searchCore.findNormalizedMatches(text, terms);
      let offset = 0;
      for (const span of spans) {
        if (span.start > offset) element.appendChild(document.createTextNode(text.slice(offset, span.start)));
        const mark = document.createElement("mark");
        mark.textContent = text.slice(span.start, span.end);
        element.appendChild(mark);
        offset = span.end;
      }
      if (offset < text.length) element.appendChild(document.createTextNode(text.slice(offset)));
      return;
    }
    const lower = text.toLocaleLowerCase();
    let offset = 0;
    while (offset < text.length) {
      const matches = terms.map((term) => ({ index: lower.indexOf(term, offset), length: term.length })).filter((match) => match.index >= 0).sort((a, b) => a.index - b.index || b.length - a.length);
      const match = matches[0];
      if (!match) { element.appendChild(document.createTextNode(text.slice(offset))); break; }
      element.appendChild(document.createTextNode(text.slice(offset, match.index)));
      const mark = document.createElement("mark");
      mark.textContent = text.slice(match.index, match.index + match.length);
      element.appendChild(mark);
      offset = match.index + match.length;
    }
  }

  function loadStaticSearchIndex() {
    if (!state.staticSearchPromise) {
      state.staticSearchPromise = requestJson(staticUrl("search-index.json")).then((payload) => {
        const documents = Array.isArray(payload) ? payload : payload.documents || [];
        // 加载后立即分片预计算搜索索引；用户打开搜索时通常已经完成。
        searchCore.warmSearchIndex?.(documents)?.catch?.(() => { /* 搜索时会同步重建 */ });
        return documents;
      }).catch((error) => {
        state.staticSearchPromise = null;
        throw error;
      });
    }
    return state.staticSearchPromise;
  }

  async function fetchSearchPage(query, offset, controller) {
    if (staticBuildData()) {
      const documents = await loadStaticSearchIndex();
      // 预热未完成时等待剩余批次，避免在事件循环里同步构建整份索引。
      await searchCore.warmSearchIndex?.(documents);
      return searchCore.searchDocuments(documents, query, {
        limit: SEARCH_LIMIT + 1,
        offset,
        dir: currentDir,
        synonyms: state.config.search?.synonyms
      });
    }
    const dirParam = currentDir ? `&dir=${encodeURIComponent(currentDir)}` : "";
    const searchEndpoint = typeof runtimeUrl === "function"
      ? runtimeUrl(`api/search?q=${encodeURIComponent(query)}&offset=${offset}&limit=${SEARCH_LIMIT + 1}${dirParam}`)
      : `/api/search?q=${encodeURIComponent(query)}&offset=${offset}&limit=${SEARCH_LIMIT + 1}${dirParam}`;
    const payload = await requestJson(searchEndpoint, controller ? { signal: controller.signal } : {});
    return payload.results || [];
  }

  async function runSearch(query, options = {}) {
    const append = options.append === true;
    cancelSearch();
    const requestId = state.searchRequestId;
    const normalized = query.trim();
    currentQuery = normalized;
    if (!append) clearSelection(normalized ? "loading" : "idle");
    if (!normalized) {
      renderRecentSearches();
      announce("输入关键词搜索文档");
      return;
    }
    const offset = append ? state.searchResults.length : 0;
    if (!append) {
      state.searchResults = [];
      searchHasMore = false;
      setMoreVisible(false);
      results.innerHTML = '<span class="search-empty"><span class="loading-spinner"></span>正在搜索正文...</span>';
      announce("正在搜索");
    } else {
      phase = "loading";
      setMoreVisible(false);
      results.setAttribute("aria-busy", "true");
    }
    const controller = createAbortController();
    state.searchAbortController = controller;
    try {
      const page = await fetchSearchPage(normalized, offset, controller);
      if (requestId !== state.searchRequestId) return;
      phase = "ready";
      results.setAttribute("aria-busy", "false");
      const existing = new Set(state.searchResults.map((result) => `${result.path}\0${result.hash || ""}`));
      const next = page.slice(0, SEARCH_LIMIT).filter((result) => !existing.has(`${result.path}\0${result.hash || ""}`));
      state.searchResults = append ? [...state.searchResults, ...next] : next;
      if (!append && next.length) rememberSearch(normalized);
      searchHasMore = page.length > SEARCH_LIMIT;
      renderSearchResults({ hasMore: searchHasMore });
    } catch (error) {
      if (requestId !== state.searchRequestId || error.name === "AbortError") return;
      if (append) {
        phase = "ready";
        results.setAttribute("aria-busy", "false");
        setMoreVisible(searchHasMore);
        announce(error.message || "加载更多失败，可以重试");
        return;
      }
      clearSelection("error");
      results.innerHTML = `<span class="search-empty">${escapeHtml(error.message || "搜索失败")}<button type="button" class="search-retry">重试搜索</button></span>`;
      announce(error.message || "搜索失败，可以重试");
      results.querySelector(".search-retry").addEventListener("click", () => runSearch(input.value));
    } finally {
      if (state.searchAbortController === controller) state.searchAbortController = null;
    }
  }

  function loadMore() {
    if (phase === "loading" || !searchHasMore || !currentQuery) return;
    runSearch(currentQuery, { append: true });
  }

  input.addEventListener("input", (event) => {
    // 输入变化立即废弃旧结果，不能等防抖计时器启动后才取消旧查询。
    cancelSearch();
    currentQuery = input.value.trim();
    clearSelection(currentQuery ? "loading" : "idle");
    searchHasMore = false;
    setMoreVisible(false);
    if (currentQuery) results.innerHTML = '<span class="search-empty">正在搜索正文...</span>';
    else renderRecentSearches();
    if (!event.isComposing) state.searchTimer = window.setTimeout(() => runSearch(input.value), SEARCH_DELAY_MS);
  });
  input.addEventListener("compositionend", () => { cancelSearch(); state.searchTimer = window.setTimeout(() => runSearch(input.value), SEARCH_DELAY_MS); });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || phase !== "ready" || input.value.trim() !== currentQuery || !state.searchResults.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      state.selectedSearchIndex = (state.selectedSearchIndex + (event.key === "ArrowDown" ? 1 : -1) + state.searchResults.length) % state.searchResults.length;
      syncSelection(true);
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = state.searchResults[state.selectedSearchIndex];
      closeSearch();
      loadDocument(result.path, true, result.hash);
    }
  });
  return { openSearch, closeSearch };
});
