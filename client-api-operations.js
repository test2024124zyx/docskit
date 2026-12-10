/* API 接口切换、Base URL 与调试历史抽屉；localStorage 不可用时自动降级。 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(root);
  else root.DocsKitApiOperations = factory(root);
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";

  const headerTools = root.DocsKitApiHeaders || (typeof require === "function" ? require("./client-api-headers") : null);

  const MAX_BODY_CHARS = 256 * 1024;
  const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
  const MAX_HISTORY_ENTRIES = 50;
  const WAIT_TIMEOUT_MS = 5000;
  const WAIT_INTERVAL_MS = 50;
  const BASE_URL_STORAGE_KEY = "docskit-api-base-url";
  const BASE_URL_HISTORY_KEY = "docskit-api-base-urls";
  const HISTORY_STORAGE_KEY = "docskit-api-history";
  const LEGACY_RESULT_PREFIX = "docskit-api-result:";
  const HISTORY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  const MAX_BASE_URL_HISTORY = 10;
  let instanceSequence = 0;
  // 凭据类请求头只在当前请求中使用，不写入 localStorage。
  const SENSITIVE_HEADER = /(?:^|[-_])(?:authorization|cookie|auth|token|secret|api-?key|key)(?:$|[-_])/i;
  const HISTORY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8.5M3 3v5.5h5.5M12 7v5l3 2"/></svg>';
  const COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="1.5" /><path d="M5 16V5a1 1 0 0 1 1-1h11" /></svg>';

  function readStorage(window) {
    try { return window.localStorage || null; } catch { return null; }
  }

  function parseStored(value) {
    try { return JSON.parse(value); } catch { return null; }
  }

  function normalizeBaseUrl(value, window) {
    if (!value) return "";
    let parsed;
    try { parsed = new URL(value, window.location.href); } catch { return ""; }
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) return "";
    return parsed.href.replace(/\/$/, "");
  }

  function readStoredBaseUrl(window) {
    const storage = readStorage(window);
    if (!storage) return "";
    try { return String(storage.getItem(BASE_URL_STORAGE_KEY) || ""); } catch { return ""; }
  }

  function persistBaseUrl(window, value) {
    const storage = readStorage(window);
    if (!storage) return;
    try {
      if (value) storage.setItem(BASE_URL_STORAGE_KEY, value);
      else storage.removeItem(BASE_URL_STORAGE_KEY);
    } catch { /* 忽略配额或访问异常 */ }
  }

  function readBaseUrlHistory(window) {
    const storage = readStorage(window);
    if (!storage) return [];
    try {
      const parsed = JSON.parse(storage.getItem(BASE_URL_HISTORY_KEY) || "[]");
      return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string" && item) : [];
    } catch { return []; }
  }

  function addBaseUrlHistory(window, value) {
    const storage = readStorage(window);
    if (!storage) return [];
    const history = [value, ...readBaseUrlHistory(window).filter((item) => item !== value)].slice(0, MAX_BASE_URL_HISTORY);
    try { storage.setItem(BASE_URL_HISTORY_KEY, JSON.stringify(history)); } catch { /* 忽略配额或访问异常 */ }
    return history;
  }

  function readHistory(window) {
    const storage = readStorage(window);
    if (!storage) return [];
    try {
      const parsed = JSON.parse(storage.getItem(HISTORY_STORAGE_KEY) || "[]");
      const entries = Array.isArray(parsed) ? parsed.filter((entry) => entry && typeof entry.url === "string") : [];
      // 历史只在本机保留 30 天，降低敏感响应长期落在 localStorage 的风险。
      const fresh = entries.filter((entry) => Date.now() - (Number(entry.savedAt) || 0) <= HISTORY_MAX_AGE_MS);
      if (fresh.length !== entries.length) writeHistory(window, fresh);
      return fresh;
    } catch { return []; }
  }

  // 清理旧版本按接口保存的结果键，避免升级后继续占用 localStorage。
  function cleanupLegacyResults(window) {
    const storage = readStorage(window);
    if (!storage) return;
    try {
      const keys = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key && key.startsWith(LEGACY_RESULT_PREFIX)) keys.push(key);
      }
      for (const key of keys) storage.removeItem(key);
    } catch { /* 忽略配额或访问异常 */ }
  }

  function writeHistory(window, entries) {
    const storage = readStorage(window);
    if (!storage) return;
    try { storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(entries)); return; } catch { /* 配额不足时丢弃最旧记录 */ }
    const trimmed = [...entries];
    while (trimmed.length) {
      trimmed.pop();
      try { storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(trimmed)); return; } catch { /* 继续收缩 */ }
    }
    try { storage.removeItem(HISTORY_STORAGE_KEY); } catch { /* 忽略访问异常 */ }
  }

  function addHistory(window, record) {
    // 最新记录在前；按条数和总字节双重限制，避免历史占满 localStorage。
    const entries = [record, ...readHistory(window)].slice(0, MAX_HISTORY_ENTRIES);
    let total = entries.reduce((sum, entry) => sum + JSON.stringify(entry).length, 0);
    while (entries.length > 1 && total > MAX_TOTAL_BYTES) total -= JSON.stringify(entries.pop()).length;
    writeHistory(window, entries);
    return entries;
  }

  function clearHistory(window) {
    const storage = readStorage(window);
    if (!storage) return;
    try { storage.removeItem(HISTORY_STORAGE_KEY); } catch { /* 忽略访问异常 */ }
  }

  // 响应体可能很大，只读取保存上限内的文本，并及时取消多余的流。
  async function readLimitedText(response, limit) {
    if (!response.body || typeof response.body.getReader !== "function") return { text: "", truncated: false };
    const Decoder = globalThis.TextDecoder;
    if (!Decoder) return { text: "", truncated: false };
    const reader = response.body.getReader();
    const decoder = new Decoder();
    let text = "";
    let truncated = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        if (text.length > limit) {
          text = text.slice(0, limit);
          truncated = true;
          break;
        }
      }
      if (!truncated) text += decoder.decode();
    } finally {
      // 取消剩余流即可，不等待取消完成，避免上游迟迟不响应时拖住结果记录。
      if (truncated) void reader.cancel().catch(() => {});
    }
    return { text, truncated };
  }

  async function recordResponse(window, options) {
    const { documentPath, method, url, status, statusText, headers, requestHeaders, response, durationMs } = options;
    let parsedUrl;
    try { parsedUrl = new URL(url, window.location.href); } catch { parsedUrl = null; }
    const clone = typeof response?.clone === "function" ? response.clone() : null;
    if (!clone) return null;
    const { text, truncated } = await readLimitedText(clone, MAX_BODY_CHARS);
    const headerEntries = [];
    if (headers?.forEach) headers.forEach((value, name) => headerEntries.push([name, value]));
    const requestEntries = Array.isArray(requestHeaders) ? requestHeaders.filter(([name]) => !SENSITIVE_HEADER.test(String(name))) : [];
    const record = {
      documentPath: documentPath || "",
      method: String(method || "GET").toUpperCase(),
      url: parsedUrl ? parsedUrl.href : String(url || ""),
      path: parsedUrl ? parsedUrl.pathname + parsedUrl.search : String(url || ""),
      status: Number(status) || 0,
      statusText: String(statusText || ""),
      durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
      savedAt: Date.now(),
      requestHeaders: requestEntries,
      headers: headerEntries.filter(([name]) => !/^set-cookie$/i.test(name)),
      body: text,
      truncated
    };
    addHistory(window, record);
    return record;
  }

  function formatHeaders(headers) {
    return (headers || []).map(([name, value]) => `${name}: ${value}`).join("\n") || "无";
  }

  // 响应体是 JSON 时按缩进展示；无法解析或非 JSON 内容保持原文。
  function formatBody(record) {
    const text = String(record.body || "");
    const contentType = (record.headers || []).find(([name]) => /^content-type$/i.test(name))?.[1] || "";
    if (!/json/i.test(contentType) && !/^\s*[\[{]/.test(text)) return text;
    try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
  }

  function create({ window, container, toolbarHost, documentPath, baseUrlState, headerState, defaultBaseUrl, allowedOrigins }) {
    // 浏览器与 JSDOM 测试都通过传入的 window 访问文档对象。
    const document = window.document;
    const baseState = baseUrlState || { value: "" };
    const origins = allowedOrigins instanceof Set ? allowedOrigins : new Set([window.location.origin]);
    const fallbackBase = defaultBaseUrl || window.location.origin;
    const instanceId = ++instanceSequence;
    cleanupLegacyResults(window);
    let switcher = null;
    let operations = [];
    let selected = "";
    let timer = null;
    let observer = null;
    let drawer = null;
    let drawerTrigger = null;
    let escapeHandler = null;
    let operationField = null;
    let openMenu = null;
    let documentClickHandler = null;
    let menuEscapeHandler = null;
    let headerEditor = null;

    function closeOpenMenu() {
      if (!openMenu) return;
      openMenu.menu.hidden = true;
      openMenu.trigger.setAttribute("aria-expanded", "false");
      openMenu = null;
    }

    function toggleMenu(trigger, menu) {
      const wasOpen = !menu.hidden;
      closeOpenMenu();
      if (wasOpen) return;
      menu.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      openMenu = { trigger, menu };
    }

    function handleDocumentClick(event) {
      if (!openMenu) return;
      if (openMenu.menu.contains(event.target) || openMenu.trigger.contains(event.target)) return;
      closeOpenMenu();
    }

    function handleMenuEscape(event) {
      if (event.key === "Escape") closeOpenMenu();
    }

    // 所有代码块都使用文档代码块结构：顶部标签、复制按钮和逐行可滚动内容。
    function createCodeBlock(label, text) {
      const block = document.createElement("div");
      block.className = "code-block markdown-code";
      const header = document.createElement("div");
      header.className = "code-header";
      const title = document.createElement("span");
      title.textContent = label;
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "copy-button";
      copy.dataset.copy = text;
      copy.innerHTML = `${COPY_ICON}<span>复制</span>`;
      header.append(title, copy);
      const pre = document.createElement("pre");
      pre.className = "markdown-code__pre";
      const code = document.createElement("code");
      code.className = "markdown-code__content";
      const core = window.DocsKitCodeBlockCore;
      if (core && typeof core.wrapHighlightedCode === "function") code.innerHTML = core.wrapHighlightedCode(core.escapeHtml(text));
      else code.textContent = text;
      pre.append(code);
      block.append(header, pre);
      return block;
    }

    function operationRows() {
      return Array.from(container.querySelectorAll(".opblock")).map((block) => {
        const method = (block.querySelector(".opblock-summary-method")?.textContent || "").trim().toUpperCase();
        const path = block.querySelector(".opblock-summary-path")?.dataset.path || "";
        return method && path ? { block, method, path, key: `${method} ${path}` } : null;
      }).filter(Boolean);
    }

    function applySelection(key) {
      selected = key;
      // Swagger 可能在执行请求后重建接口节点，隐藏状态按当前 DOM 实时匹配。
      for (const row of operationRows()) row.block.hidden = row.key !== key;
      // 只显示包含当前接口的分组标题。
      container.querySelectorAll(".opblock-tag-section").forEach((section) => {
        section.hidden = !Array.from(section.querySelectorAll(".opblock")).some((block) => !block.hidden);
      });
      operationField?.__sync?.();
    }

    function closeDrawer() {
      if (!drawer) return;
      drawer.root.hidden = true;
      drawer.overlay.hidden = true;
      if (escapeHandler) { document.removeEventListener("keydown", escapeHandler); escapeHandler = null; }
      drawerTrigger?.focus({ preventScroll: true });
      drawerTrigger = null;
    }

    function renderHistoryList() {
      if (!drawer) return;
      const query = drawer.search.value.trim().toLocaleLowerCase();
      const entries = readHistory(window).filter((entry) => {
        if (!query) return true;
        return `${entry.method} ${entry.url} ${entry.status}`.toLocaleLowerCase().includes(query);
      });
      drawer.list.replaceChildren();
      if (!entries.length) {
        const empty = document.createElement("p");
        empty.className = "api-history-drawer__empty";
        empty.textContent = query ? "没有匹配的请求地址" : "还没有调试历史";
        drawer.list.append(empty);
        return;
      }
      for (const entry of entries) {
        const item = document.createElement("details");
        item.className = "api-history-item";
        const summary = document.createElement("summary");
        summary.className = "api-history-item__summary";
        const method = document.createElement("span");
        method.className = "api-history-item__method";
        method.textContent = entry.method;
        const path = document.createElement("span");
        path.className = "api-history-item__url";
        path.textContent = entry.path || entry.url;
        path.title = entry.url;
        const status = document.createElement("span");
        status.className = "api-history-item__status";
        status.textContent = String(entry.status || "");
        const time = document.createElement("time");
        time.className = "api-history-item__time";
        time.textContent = new Date(Number(entry.savedAt) || Date.now()).toLocaleString("zh-CN");
        summary.append(method, path, status, time);
        const content = document.createElement("div");
        content.className = "api-history-item__content";
        const request = document.createElement("div");
        request.className = "api-result-card__request";
        request.textContent = `请求：${entry.method} ${entry.url}`;
        content.append(
          request,
          createCodeBlock("请求头", formatHeaders(entry.requestHeaders)),
          createCodeBlock("响应头", formatHeaders(entry.headers)),
          createCodeBlock("响应体", formatBody(entry))
        );
        if (entry.truncated) {
          const note = document.createElement("span");
          note.className = "api-result-card__truncated";
          note.textContent = "（响应体过大，仅保存前 256 KB）";
          content.append(note);
        }
        item.append(summary, content);
        drawer.list.append(item);
      }
    }

    function ensureDrawer() {
      if (drawer) return drawer;
      const overlay = document.createElement("div");
      overlay.className = "api-history-overlay";
      overlay.hidden = true;
      overlay.addEventListener("click", closeDrawer);

      const root = document.createElement("aside");
      root.className = "api-history-drawer";
      root.id = `docskit-api-history-${instanceId}`;
      root.setAttribute("role", "dialog");
      root.setAttribute("aria-modal", "true");
      root.setAttribute("aria-label", "调试历史");
      root.hidden = true;

      const header = document.createElement("div");
      header.className = "api-history-drawer__header";
      const title = document.createElement("strong");
      title.textContent = "调试历史";
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "api-history-drawer__clear";
      clear.textContent = "清空";
      clear.addEventListener("click", () => { clearHistory(window); drawer.search.value = ""; renderHistoryList(); });
      const close = document.createElement("button");
      close.type = "button";
      close.className = "api-history-drawer__close";
      close.setAttribute("aria-label", "关闭调试历史");
      close.textContent = "×";
      close.addEventListener("click", closeDrawer);
      header.append(title, clear, close);

      const search = document.createElement("input");
      search.type = "search";
      search.className = "api-history-drawer__search";
      search.placeholder = "搜索请求地址…";
      search.setAttribute("aria-label", "搜索请求地址");
      search.addEventListener("input", renderHistoryList);

      const list = document.createElement("div");
      list.className = "api-history-drawer__list";
      root.append(header, search, list);
      document.body.append(overlay, root);
      drawer = { root, overlay, search, list };
      return drawer;
    }

    function openDrawer(trigger) {
      ensureDrawer();
      // 重复打开时替换旧的键盘监听，避免监听器累积。
      if (escapeHandler) { document.removeEventListener("keydown", escapeHandler); escapeHandler = null; }
      drawerTrigger = trigger || null;
      renderHistoryList();
      drawer.root.hidden = false;
      drawer.overlay.hidden = false;
      // 强制一次布局，让抽屉内代码块的深色背景在首帧绘制，避免滚动后才刷新。
      void drawer.root.offsetHeight;
      drawer.search.focus({ preventScroll: true });
      escapeHandler = (event) => { if (event.key === "Escape") closeDrawer(); };
      document.addEventListener("keydown", escapeHandler);
    }

    // 每个接口标题行右侧提供历史入口，与 Swagger 的复制路径按钮并排。
    function injectSummaryActions() {
      for (const summary of container.querySelectorAll(".opblock-summary:not([data-docskit-history])")) {
        summary.dataset.docskitHistory = "true";
        const history = document.createElement("button");
        history.type = "button";
        history.className = "api-history-summary-action";
        history.title = "调试历史";
        history.setAttribute("aria-label", "打开调试历史");
        history.innerHTML = HISTORY_ICON;
        history.addEventListener("click", (event) => {
          event.stopPropagation();
          openDrawer(history);
        });
        const copy = summary.querySelector(".view-line-link.copy-to-clipboard");
        if (copy) copy.after(history);
        else summary.append(history);
      }
    }

    // 给 Swagger 原生代码块插入统一标题栏；保留 React 节点，只添加类和兄弟节点。
    function ensureCodeHeader(pre, label, shell) {
      const text = pre.textContent;
      let header = pre.previousElementSibling;
      if (header && header.classList.contains("api-code-header")) {
        const copy = header.querySelector(".copy-button");
        if (copy) copy.dataset.copy = text;
        return header;
      }
      header = document.createElement("div");
      header.className = shell ? "api-code-header api-code-shell-header" : "api-code-header";
      const title = document.createElement("span");
      title.textContent = label;
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "copy-button";
      copy.dataset.copy = text;
      copy.innerHTML = `${COPY_ICON}<span>复制</span>`;
      header.append(title, copy);
      pre.parentNode.insertBefore(header, pre);
      return header;
    }

    // Request URL、响应头、请求耗时等 Swagger 原生 pre 只叠加统一样式与标题栏。
    function decorateMicrolightBlocks() {
      for (const pre of container.querySelectorAll("pre.microlight")) {
        if (pre.closest(".highlight-code")) continue;
        const requestUrl = pre.closest(".request-url");
        let label = "代码示例";
        let heading = null;
        if (requestUrl) {
          label = "Request URL";
          heading = requestUrl.querySelector("h4");
        } else {
          const previous = pre.previousElementSibling;
          if (previous && previous.tagName === "H5") {
            label = previous.textContent.trim() || label;
            heading = previous;
          }
        }
        const headerLines = pre.querySelectorAll(".headerline");
        // Swagger 用 display:block 的 span 表示每个响应头，textContent 会丢掉元素间换行。
        const text = headerLines.length
          ? Array.from(headerLines, (line) => line.textContent.trim()).join("\n")
          : pre.textContent;
        pre.classList.add("markdown-code__content", "markdown-code__scroll", "api-code-shell");
        ensureCodeHeader(pre, label, true).querySelector(".copy-button").dataset.copy = text;
        if (heading) heading.hidden = true;
      }
    }

    // Try it out 与 Cancel 通过 CSS 图标展示，不修改按钮内容，避免 React 更新失败。
    function decorateTryOutButtons() {
      for (const button of container.querySelectorAll(".try-out__btn")) button.classList.add("api-try-out-button");
    }

    // Swagger 响应体只叠加统一样式，保留原有 pre 与 React 节点。
    function decorateResponseBlocks() {
      for (const highlight of container.querySelectorAll(".highlight-code")) {
        highlight.classList.add("code-block", "markdown-code");
        const pre = highlight.querySelector("pre");
        if (!pre) continue;
        highlight.querySelectorAll(".copy-to-clipboard, .download-contents").forEach((node) => { node.hidden = true; });
        const label = highlight.closest(".live-responses-table") ? "Response body" : "示例代码";
        let header = Array.from(highlight.children).find((child) => child.classList.contains("api-code-header"));
        if (!header) {
          header = document.createElement("div");
          header.className = "api-code-header";
          const title = document.createElement("span");
          title.textContent = label;
          const copy = document.createElement("button");
          copy.type = "button";
          copy.className = "copy-button";
          copy.innerHTML = `${COPY_ICON}<span>复制</span>`;
          header.append(title, copy);
          highlight.prepend(header);
        }
        const copy = header.querySelector(".copy-button");
        if (copy) copy.dataset.copy = pre.textContent;
        pre.classList.add("markdown-code__content", "markdown-code__scroll");
      }
    }

    // Base URL 输入框记住上次配置和最近使用的地址，实际目标仍需通过白名单校验。
    function buildBaseUrl() {
      const field = document.createElement("div");
      field.className = "api-field api-base-url";
      const caption = document.createElement("span");
      caption.className = "api-field__label";
      caption.textContent = "Base URL";
      const row = document.createElement("div");
      row.className = "api-base-url__row";
      const control = document.createElement("div");
      control.className = "api-base-url__control";
      const input = document.createElement("input");
      input.type = "url";
      input.className = "api-base-url__input";
      input.setAttribute("aria-label", "调试 Base URL");
      const historyTrigger = document.createElement("button");
      historyTrigger.type = "button";
      historyTrigger.className = "api-base-url__history-trigger";
      historyTrigger.setAttribute("aria-haspopup", "listbox");
      historyTrigger.setAttribute("aria-expanded", "false");
      historyTrigger.setAttribute("aria-label", "Base URL 历史");
      historyTrigger.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>';
      const menu = document.createElement("div");
      menu.className = "api-menu";
      menu.setAttribute("role", "listbox");
      menu.hidden = true;
      const apply = document.createElement("button");
      apply.type = "button";
      apply.className = "api-base-url__apply";
      apply.textContent = "应用";
      const error = document.createElement("span");
      error.className = "api-base-url__error";
      error.setAttribute("role", "alert");

      // 上次保存的地址可能因合同变化不再被允许，初始化时静默回退到合同默认。
      const saved = normalizeBaseUrl(readStoredBaseUrl(window), window);
      if (saved && origins.has(new URL(saved).origin)) baseState.value = saved;
      else baseState.value = "";
      input.value = baseState.value || fallbackBase;

      const renderHistoryMenu = () => {
        const values = [...new Set([baseState.value, ...readBaseUrlHistory(window)].filter(Boolean))].slice(0, MAX_BASE_URL_HISTORY);
        menu.replaceChildren();
        if (!values.length) {
          const empty = document.createElement("span");
          empty.className = "api-menu__empty";
          empty.textContent = "暂无历史地址";
          menu.append(empty);
          return;
        }
        for (const value of values) {
          const item = document.createElement("button");
          item.type = "button";
          item.className = "api-menu__item";
          item.textContent = value;
          item.addEventListener("click", () => {
            input.value = value;
            applyBaseUrl();
            closeOpenMenu();
          });
          menu.append(item);
        }
      };

      const applyBaseUrl = () => {
        error.textContent = "";
        input.removeAttribute("aria-invalid");
        const raw = input.value.trim();
        if (!raw) {
          baseState.value = "";
          persistBaseUrl(window, "");
          return;
        }
        const normalized = normalizeBaseUrl(raw, window);
        if (!normalized) {
          error.textContent = "请输入不含凭据、查询和锚点的 HTTP(S) 地址";
          input.setAttribute("aria-invalid", "true");
          return;
        }
        if (!origins.has(new URL(normalized).origin)) {
          error.textContent = "该地址未在 OpenAPI 合同或代理白名单中声明";
          input.setAttribute("aria-invalid", "true");
          return;
        }
        baseState.value = normalized;
        persistBaseUrl(window, normalized);
        addBaseUrlHistory(window, normalized);
        input.value = normalized;
        if (!menu.hidden) renderHistoryMenu();
      };

      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") { event.preventDefault(); applyBaseUrl(); }
      });
      historyTrigger.addEventListener("click", () => {
        renderHistoryMenu();
        toggleMenu(historyTrigger, menu);
      });
      apply.addEventListener("click", applyBaseUrl);
      control.append(input, historyTrigger, menu);
      row.append(control, apply);
      field.append(caption, row, error);
      return field;
    }

    function buildOperationField() {
      const field = document.createElement("div");
      field.className = "api-field api-operation-field";
      const caption = document.createElement("span");
      caption.className = "api-field__label";
      caption.textContent = "选择接口";
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "api-select-trigger";
      trigger.setAttribute("aria-haspopup", "listbox");
      trigger.setAttribute("aria-expanded", "false");
      trigger.setAttribute("aria-label", "选择调试接口");
      trigger.innerHTML = '<span class="api-select-trigger__text"></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>';
      const textNode = trigger.querySelector(".api-select-trigger__text");
      const menu = document.createElement("div");
      menu.className = "api-menu";
      menu.setAttribute("role", "listbox");
      menu.hidden = true;
      const items = operations.map((operation) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "api-menu__item";
        item.setAttribute("role", "option");
        item.dataset.value = operation.key;
        item.textContent = `${operation.method} ${operation.path}`;
        item.addEventListener("click", () => {
          applySelection(operation.key);
          closeOpenMenu();
        });
        menu.append(item);
        return item;
      });
      const sync = () => {
        const operation = operations.find((item) => item.key === selected) || operations[0];
        textNode.textContent = operation ? `${operation.method} ${operation.path}` : "选择接口";
        for (const item of items) {
          const active = item.dataset.value === selected;
          item.classList.toggle("is-selected", active);
          item.setAttribute("aria-selected", String(active));
        }
      };
      trigger.addEventListener("click", () => toggleMenu(trigger, menu));
      field.append(caption, trigger, menu);
      field.__sync = sync;
      sync();
      return field;
    }

    function build(rows) {
      operations = rows;
      switcher = document.createElement("div");
      switcher.className = "api-operation-switcher";
      operationField = buildOperationField();
      switcher.append(operationField, buildBaseUrl());
      if (headerState && headerTools?.createEditor) {
        headerEditor = headerTools.createEditor({ window, state: headerState });
        switcher.append(headerEditor.element);
      }
      if (toolbarHost) toolbarHost.append(switcher);
      else container.parentNode.insertBefore(switcher, container);
      applySelection(operations[0]?.key || "");
    }

    function start() {
      const started = Date.now();
      const wait = () => {
        const rows = operationRows();
        if (!rows.length) {
          if (Date.now() - started > WAIT_TIMEOUT_MS) return;
          timer = window.setTimeout(wait, WAIT_INTERVAL_MS);
          return;
        }
        build(rows);
        documentClickHandler = handleDocumentClick;
        menuEscapeHandler = handleMenuEscape;
        document.addEventListener("click", documentClickHandler);
        document.addEventListener("keydown", menuEscapeHandler);
        // Swagger UI 会在每次执行后重建摘要、响应体与按钮，观察并补充统一入口。
        observer = new window.MutationObserver(() => {
          injectSummaryActions();
          decorateResponseBlocks();
          decorateMicrolightBlocks();
          decorateTryOutButtons();
        });
        observer.observe(container, { childList: true, subtree: true });
        injectSummaryActions();
        decorateResponseBlocks();
        decorateMicrolightBlocks();
        decorateTryOutButtons();
      };
      wait();
    }

    function unmount() {
      if (timer) window.clearTimeout(timer);
      timer = null;
      if (documentClickHandler) document.removeEventListener("click", documentClickHandler);
      if (menuEscapeHandler) document.removeEventListener("keydown", menuEscapeHandler);
      documentClickHandler = null;
      menuEscapeHandler = null;
      closeOpenMenu();
      observer?.disconnect();
      observer = null;
      closeDrawer();
      drawer?.root.remove();
      drawer?.overlay.remove();
      drawer = null;
      headerEditor?.destroy();
      headerEditor?.element.remove();
      headerEditor = null;
      switcher?.remove();
      switcher = null;
      operations = [];
      selected = "";
    }

    return {
      start,
      unmount,
      recordResponse: async (payload) => {
        const record = await recordResponse(window, payload);
        if (drawer && !drawer.root.hidden) renderHistoryList();
        return record;
      }
    };
  }

  return { create, recordResponse, readHistory, addHistory, clearHistory, HISTORY_STORAGE_KEY, MAX_BODY_CHARS };
});
