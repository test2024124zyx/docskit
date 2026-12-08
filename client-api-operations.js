/* API 接口切换与调试结果持久化；localStorage 不可用时自动降级为仅当前会话。 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DocsKitApiOperations = factory();
})(typeof window === "undefined" ? globalThis : window, function () {
  "use strict";

  const RESULT_PREFIX = "docskit-api-result:";
  const MAX_BODY_CHARS = 256 * 1024;
  const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
  const WAIT_TIMEOUT_MS = 5000;
  const WAIT_INTERVAL_MS = 50;
  // 凭据类请求头只在当前请求中使用，不写入 localStorage。
  const SENSITIVE_HEADER = /^(?:authorization|cookie|proxy-authorization|x-api-key|x-auth-token)$/i;

  function storageKey(documentPath, method, pathname) {
    return `${RESULT_PREFIX}${documentPath || ""}:${String(method || "GET").toUpperCase()}:${pathname || ""}`;
  }

  function readStorage(window) {
    try { return window.localStorage || null; } catch { return null; }
  }

  function parseStored(value) {
    try { return JSON.parse(value); } catch { return null; }
  }

  // 按保存时间清理最旧记录，避免多个接口的响应体占满 localStorage。
  function pruneResults(storage) {
    try {
      const entries = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key || !key.startsWith(RESULT_PREFIX)) continue;
        const value = storage.getItem(key) || "";
        entries.push({ key, size: key.length + value.length, savedAt: Number(parseStored(value)?.savedAt) || 0 });
      }
      let total = entries.reduce((sum, entry) => sum + entry.size, 0);
      if (total <= MAX_TOTAL_BYTES) return;
      entries.sort((first, second) => first.savedAt - second.savedAt);
      for (const entry of entries) {
        if (total <= MAX_TOTAL_BYTES) break;
        storage.removeItem(entry.key);
        total -= entry.size;
      }
    } catch { /* 配额或访问异常时保留现有记录 */ }
  }

  function saveResult(window, documentPath, method, pathname, result) {
    const storage = readStorage(window);
    if (!storage) return false;
    try {
      pruneResults(storage);
      storage.setItem(storageKey(documentPath, method, pathname), JSON.stringify(result));
      return true;
    } catch { return false; }
  }

  function loadResult(window, documentPath, method, pathname) {
    const storage = readStorage(window);
    if (!storage) return null;
    try {
      const value = storage.getItem(storageKey(documentPath, method, pathname));
      return value ? parseStored(value) : null;
    } catch { return null; }
  }

  function clearResult(window, documentPath, method, pathname) {
    const storage = readStorage(window);
    if (!storage) return;
    try { storage.removeItem(storageKey(documentPath, method, pathname)); } catch { /* 忽略访问异常 */ }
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
    let pathname = "";
    try { pathname = new URL(url, window.location.href).pathname; } catch { pathname = String(url || ""); }
    const clone = typeof response?.clone === "function" ? response.clone() : null;
    if (!clone) return;
    const { text, truncated } = await readLimitedText(clone, MAX_BODY_CHARS);
    const headerEntries = [];
    if (headers?.forEach) headers.forEach((value, name) => headerEntries.push([name, value]));
    const requestEntries = Array.isArray(requestHeaders) ? requestHeaders.filter(([name]) => !SENSITIVE_HEADER.test(String(name))) : [];
    saveResult(window, documentPath, method, pathname, {
      status: Number(status) || 0,
      statusText: String(statusText || ""),
      durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
      savedAt: Date.now(),
      requestHeaders: requestEntries,
      headers: headerEntries.filter(([name]) => !/^set-cookie$/i.test(name)),
      body: text,
      truncated
    });
  }

  function create({ window, container, documentPath }) {
    // 浏览器与 JSDOM 测试都通过传入的 window 访问文档对象。
    const document = window.document;
    let switcher = null;
    let card = null;
    let operations = [];
    let selected = "";
    let timer = null;

    function operationRows() {
      return Array.from(container.querySelectorAll(".opblock")).map((block) => {
        const method = (block.querySelector(".opblock-summary-method")?.textContent || "").trim().toUpperCase();
        const path = block.querySelector(".opblock-summary-path")?.dataset.path || "";
        return method && path ? { block, method, path, key: `${method} ${path}` } : null;
      }).filter(Boolean);
    }

    function currentOperation() {
      return operations.find((operation) => operation.key === selected) || null;
    }

    function renderCard() {
      if (!card) return;
      const operation = currentOperation();
      const result = operation ? loadResult(window, documentPath, operation.method, operation.path) : null;
      card.replaceChildren();
      if (!result) { card.hidden = true; return; }
      card.hidden = false;

      const header = document.createElement("div");
      header.className = "api-result-card__header";
      const title = document.createElement("strong");
      title.textContent = "上次调试结果";
      const meta = document.createElement("span");
      meta.className = "api-result-card__meta";
      const savedAt = new Date(Number(result.savedAt) || Date.now());
      meta.textContent = `${result.status} ${result.statusText || ""} · ${result.durationMs} ms · ${savedAt.toLocaleString("zh-CN")}`;
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "api-result-card__clear";
      clear.textContent = "清除";
      clear.addEventListener("click", () => {
        if (operation) clearResult(window, documentPath, operation.method, operation.path);
        renderCard();
      });
      header.append(title, meta, clear);

      const requestLine = document.createElement("div");
      requestLine.className = "api-result-card__headers";
      requestLine.textContent = `请求头：${(result.requestHeaders || []).map(([name, value]) => `${name}: ${value}`).join(" · ") || "无"}`;
      const responseLine = document.createElement("div");
      responseLine.className = "api-result-card__headers";
      responseLine.textContent = `响应头：${(result.headers || []).map(([name, value]) => `${name}: ${value}`).join(" · ") || "无"}`;
      const body = document.createElement("pre");
      body.className = "api-result-card__body";
      body.textContent = String(result.body || "");
      card.append(header, requestLine, responseLine, body);
      if (result.truncated) {
        const note = document.createElement("span");
        note.className = "api-result-card__truncated";
        note.textContent = "（响应体过大，仅保存前 256 KB）";
        card.append(note);
      }
    }

    function applySelection(key) {
      selected = key;
      for (const operation of operations) operation.block.hidden = operation.key !== key;
      // 只显示包含当前接口的分组标题。
      container.querySelectorAll(".opblock-tag-section").forEach((section) => {
        section.hidden = !Array.from(section.querySelectorAll(".opblock")).some((block) => !block.hidden);
      });
      renderCard();
    }

    function build(rows) {
      operations = rows;
      switcher = document.createElement("div");
      switcher.className = "api-operation-switcher";
      const label = document.createElement("label");
      label.className = "api-operation-switcher__label";
      const caption = document.createElement("span");
      caption.textContent = "选择接口";
      const select = document.createElement("select");
      select.className = "api-operation-switcher__select";
      select.setAttribute("aria-label", "选择调试接口");
      for (const operation of operations) {
        const option = document.createElement("option");
        option.value = operation.key;
        option.textContent = `${operation.method} ${operation.path}`;
        select.append(option);
      }
      select.addEventListener("change", () => applySelection(select.value));
      label.append(caption, select);
      switcher.append(label);
      container.parentNode.insertBefore(switcher, container);

      card = document.createElement("section");
      card.className = "api-result-card";
      card.hidden = true;
      container.after(card);

      applySelection(operations[0]?.key || "");
      select.value = selected;
    }

    function start() {
      const started = Date.now();
      const wait = () => {
        const rows = operationRows();
        if (rows.length) { build(rows); return; }
        if (Date.now() - started > WAIT_TIMEOUT_MS) return;
        timer = window.setTimeout(wait, WAIT_INTERVAL_MS);
      };
      wait();
    }

    function unmount() {
      if (timer) window.clearTimeout(timer);
      timer = null;
      switcher?.remove();
      card?.remove();
      switcher = null;
      card = null;
      operations = [];
      selected = "";
    }

    return {
      start,
      unmount,
      renderCard,
      recordResponse: async (payload) => {
        await recordResponse(window, payload);
        renderCard();
      }
    };
  }

  return { create, recordResponse, saveResult, loadResult, clearResult, storageKey, MAX_BODY_CHARS };
});
