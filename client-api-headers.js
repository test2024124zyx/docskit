/* API 调试自定义请求头：当前文档全局生效，保存在 sessionStorage，关闭标签页后自动清除。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitApiHeaders = api;
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";

  const STORAGE_PREFIX = "docskit-api-headers:";
  const MAX_HEADERS = 20;
  const MAX_NAME_LENGTH = 64;
  const MAX_VALUE_LENGTH = 4096;
  // 代理单次最多 16 KiB，这里预留编码和其他头的空间。
  const MAX_TOTAL_BYTES = 12 * 1024;
  const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
  // 头部值只能是 HTTP 允许的 Latin-1 文本，中文和换行会被浏览器拒绝。
  const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/;
  const BLOCKED_HEADERS = new Set([
    "host", "cookie", "content-length", "connection", "keep-alive", "proxy-authenticate",
    "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding",
    "upgrade", "expect"
  ]);
  const SENSITIVE_HEADER = /(?:^|[-_])(?:authorization|cookie|auth|token|secret|api-?key|key)(?:$|[-_])/i;
  const PRESET_HEADERS = [
    { name: "Authorization", label: "Bearer 认证" },
    { name: "X-API-Key", label: "API Key" }
  ];
  const CHEVRON_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>';
  let sequence = 0;

  function generateId() {
    sequence += 1;
    return `api-header-${Date.now().toString(36)}-${sequence}`;
  }

  function getSessionStorage(window) {
    try { return window?.sessionStorage || null; } catch { return null; }
  }

  function storageKey(documentPath) {
    return `${STORAGE_PREFIX}${documentPath || ""}`;
  }

  function normalizeEntries(value) {
    if (!Array.isArray(value)) return [];
    return value
      .filter((entry) => entry && typeof entry === "object")
      .slice(0, MAX_HEADERS)
      .map((entry) => ({
        id: generateId(),
        name: String(entry.name ?? ""),
        value: String(entry.value ?? ""),
        enabled: entry.enabled !== false
      }))
      .filter((entry) => entry.name || entry.value);
  }

  function readEntries(window, documentPath) {
    const storage = getSessionStorage(window);
    if (!storage) return [];
    try {
      const raw = storage.getItem(storageKey(documentPath));
      return raw ? normalizeEntries(JSON.parse(raw)) : [];
    } catch { return []; }
  }

  function writeEntries(window, documentPath, entries) {
    const storage = getSessionStorage(window);
    if (!storage) return false;
    try {
      const serialized = entries
        .filter((entry) => entry.name || entry.value)
        .map(({ name, value, enabled }) => ({ name, value, enabled }));
      if (!serialized.length) storage.removeItem(storageKey(documentPath));
      else storage.setItem(storageKey(documentPath), JSON.stringify(serialized));
      return true;
    } catch { return false; }
  }

  function validateEntry(entry) {
    const name = String(entry?.name ?? "");
    const value = String(entry?.value ?? "");
    if (!name && !value) return "";
    if (!name) return "请填写请求头名称";
    if (name.length > MAX_NAME_LENGTH) return `请求头名称不能超过 ${MAX_NAME_LENGTH} 个字符`;
    if (!HEADER_NAME.test(name)) return "请求头名称只能包含字母、数字和 !#$%&'*+-.^_`|~";
    const lower = name.toLowerCase();
    if (lower === "cookie") return "浏览器和代理不允许自定义 Cookie，请使用 Authorization 或 X-API-Key";
    if (BLOCKED_HEADERS.has(lower) || lower.startsWith("x-docskit-")) return "该请求头由浏览器或代理管理，不能自定义";
    if (value.length > MAX_VALUE_LENGTH) return `请求头值不能超过 ${MAX_VALUE_LENGTH} 个字符`;
    if (!HEADER_VALUE.test(value)) return "请求头值不能包含换行、控制字符或中文等非 Latin-1 字符";
    return "";
  }

  function evaluateEntries(entries) {
    const headers = [];
    const overBudgetIds = new Set();
    const reasonById = new Map();
    let totalBytes = 0;
    for (const entry of entries || []) {
      if (!entry || entry.enabled === false) continue;
      const name = String(entry.name ?? "");
      const value = String(entry.value ?? "");
      // 尚未填写名称的占位空行不参与发送，也不计入有效数量。
      if (!name.trim()) continue;
      if (validateEntry(entry)) continue;
      const lower = name.toLowerCase();
      const bytes = name.length + value.length + 2;
      const existingIndex = headers.findIndex((item) => item.name.toLowerCase() === lower);
      if (existingIndex >= 0) {
        const previous = headers[existingIndex];
        const previousBytes = previous.name.length + previous.value.length + 2;
        if (totalBytes - previousBytes + bytes > MAX_TOTAL_BYTES) {
          if (entry.id) {
            overBudgetIds.add(entry.id);
            reasonById.set(entry.id, "超出请求头总大小限制（12 KiB），该请求头不会发送");
          }
          continue;
        }
        totalBytes = totalBytes - previousBytes + bytes;
        headers[existingIndex] = { name, value };
        continue;
      }
      if (totalBytes + bytes > MAX_TOTAL_BYTES) {
        if (entry.id) {
          overBudgetIds.add(entry.id);
          reasonById.set(entry.id, "超出请求头总大小限制（12 KiB），该请求头不会发送");
        }
        continue;
      }
      totalBytes += bytes;
      headers.push({ name, value });
    }
    return { headers, totalBytes, overBudgetIds, reasonById };
  }

  function toRequestHeaders(entries) {
    return evaluateEntries(entries).headers;
  }

  function toPlainHeaders(source) {
    if (!source) return {};
    if (typeof source.toJS === "function") return { ...source.toJS() };
    if (typeof source.forEach === "function") {
      const result = {};
      source.forEach((value, name) => { result[name] = value; });
      return result;
    }
    return { ...source };
  }

  function mergeHeaders(source, entries) {
    const headers = toPlainHeaders(source);
    for (const { name, value } of toRequestHeaders(entries)) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
      }
      headers[name] = value;
    }
    return headers;
  }

  function isImmutableHeaders(value) {
    return Boolean(value)
      && typeof value.toJS === "function"
      && typeof value.keySeq === "function"
      && typeof value.set === "function"
      && typeof value.delete === "function";
  }

  function mergeRequestHeaders(request, entries) {
    if (!toRequestHeaders(entries).length) return request;
    const sourceHeaders = typeof request?.get === "function" ? request.get("headers") : request?.headers;
    // Swagger 请求示例生成器读取 Immutable Map 的 size/entries，不能替换成普通对象。
    if (isImmutableHeaders(sourceHeaders)) {
      let headers = sourceHeaders;
      for (const { name, value } of toRequestHeaders(entries)) {
        for (const key of headers.keySeq().toArray()) {
          if (String(key).toLowerCase() === name.toLowerCase()) headers = headers.delete(key);
        }
        headers = headers.set(name, value);
      }
      if (typeof request?.set === "function") return request.set("headers", headers);
      return { ...(request || {}), headers };
    }
    const headers = mergeHeaders(sourceHeaders, entries);
    if (typeof request?.set === "function") return request.set("headers", headers);
    return { ...(request || {}), headers };
  }

  function replaceRequestHeaders(request, baseHeaders, entries) {
    const merged = mergeHeaders(baseHeaders, entries);
    const sourceHeaders = typeof request?.get === "function" ? request.get("headers") : request?.headers;
    if (isImmutableHeaders(sourceHeaders)) {
      let headers = typeof sourceHeaders.clear === "function"
        ? sourceHeaders.clear()
        : sourceHeaders.keySeq().toArray().reduce((current, key) => current.delete(key), sourceHeaders);
      for (const [name, value] of Object.entries(merged)) headers = headers.set(name, value);
      if (typeof request?.set === "function") return request.set("headers", headers);
      return { ...(request || {}), headers };
    }
    if (typeof request?.set === "function") return request.set("headers", merged);
    return { ...(request || {}), headers: merged };
  }

  function createState({ window, documentPath } = {}) {
    const path = typeof documentPath === "string" ? documentPath : "";
    const listeners = new Set();
    const state = {
      entries: readEntries(window, path),
      subscribe(listener) {
        if (typeof listener !== "function") return () => {};
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      notify() {
        for (const listener of listeners) {
          try { listener(); } catch { /* 订阅者异常不能中断请求头编辑 */ }
        }
      },
      persist() {
        writeEntries(window, path, state.entries);
      },
      addEntry(partial = {}) {
        if (state.entries.length >= MAX_HEADERS) return null;
        const entry = {
          id: generateId(),
          name: String(partial.name ?? ""),
          value: String(partial.value ?? ""),
          enabled: partial.enabled !== false
        };
        state.entries.push(entry);
        state.persist();
        state.notify();
        return entry;
      },
      updateEntry(id, patch = {}) {
        const entry = state.entries.find((item) => item.id === id);
        if (!entry) return false;
        if (patch.name !== undefined) entry.name = String(patch.name);
        if (patch.value !== undefined) entry.value = String(patch.value);
        if (patch.enabled !== undefined) entry.enabled = patch.enabled !== false;
        state.persist();
        state.notify();
        return true;
      },
      removeEntry(id) {
        const next = state.entries.filter((item) => item.id !== id);
        if (next.length === state.entries.length) return false;
        state.entries = next;
        state.persist();
        state.notify();
        return true;
      },
      clear() {
        state.entries = [];
        state.persist();
        state.notify();
      }
    };
    return state;
  }

  function createEditor({ window, state }) {
    const document = window.document;
    const panelId = `api-headers-panel-${++sequence}`;
    const element = document.createElement("div");
    element.className = "api-headers api-field";

    const label = document.createElement("span");
    label.className = "api-field__label";
    label.textContent = "请求头";

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "api-headers__toggle";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", panelId);
    toggle.innerHTML = `<span class="api-headers__summary"><span>配置请求头</span><span class="api-headers__count" aria-hidden="true">0</span></span>${CHEVRON_ICON}`;

    const panel = document.createElement("div");
    panel.className = "api-headers__panel";
    panel.id = panelId;
    panel.hidden = true;

    const notice = document.createElement("p");
    notice.className = "api-headers__notice";
    notice.textContent = "请求头会附加到当前文档的所有调试请求，并保存在当前浏览器会话；关闭标签页后自动清除，请勿在公共设备上填写认证信息。同名请求头以这里配置的值为准，请求示例会包含这里的值。";

    const budgetNotice = document.createElement("p");
    budgetNotice.className = "api-headers__budget-error";
    budgetNotice.setAttribute("role", "alert");
    budgetNotice.hidden = true;

    const list = document.createElement("div");
    list.className = "api-headers__list";

    const actions = document.createElement("div");
    actions.className = "api-headers__actions";
    const addButton = document.createElement("button");
    addButton.type = "button";
    addButton.className = "api-headers__action api-headers__action--primary api-headers__add";
    addButton.textContent = "添加请求头";
    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.className = "api-headers__action api-headers__action--danger api-headers__clear";
    clearButton.textContent = "清空";
    actions.append(addButton);
    for (const preset of PRESET_HEADERS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "api-headers__action";
      button.dataset.preset = preset.name === "Authorization" ? "authorization" : "api-key";
      button.textContent = preset.label;
      button.addEventListener("click", () => applyPreset(preset.name));
      actions.append(button);
    }
    actions.append(clearButton);

    const countNode = toggle.querySelector(".api-headers__count");
    let rowSyncs = [];
    let latestEvaluation = evaluateEntries(state.entries);

    function refreshSummary() {
      latestEvaluation = evaluateEntries(state.entries);
      const count = latestEvaluation.headers.length;
      const skipped = latestEvaluation.overBudgetIds.size;
      countNode.textContent = String(count);
      countNode.hidden = false;
      toggle.setAttribute("aria-label", count ? `配置请求头，已启用 ${count} 条` : "配置请求头");
      clearButton.disabled = state.entries.length === 0;
      const atLimit = state.entries.length >= MAX_HEADERS;
      addButton.disabled = atLimit;
      addButton.title = atLimit ? `最多 ${MAX_HEADERS} 条请求头` : "";
      budgetNotice.hidden = skipped === 0;
      budgetNotice.textContent = skipped > 0
        ? `有 ${skipped} 条已启用的请求头超出 12 KiB 总大小限制，不会随请求发送。`
        : "";
      for (const syncRow of rowSyncs) syncRow(latestEvaluation);
    }

    function focusRow(id, field = "name") {
      const row = list.querySelector(`[data-id="${id}"]`);
      const selector = field === "value" ? ".api-header-row__value" : ".api-header-row__name";
      row?.querySelector(selector)?.focus({ preventScroll: true });
    }

    function buildRow(entry) {
      const row = document.createElement("div");
      row.className = "api-header-row";
      row.dataset.id = entry.id;

      const enableWrap = document.createElement("label");
      enableWrap.className = "api-header-row__enable";
      const enabled = document.createElement("input");
      enabled.type = "checkbox";
      enabled.checked = entry.enabled;
      enableWrap.append(enabled);

      const fields = document.createElement("div");
      fields.className = "api-header-row__fields";
      const name = document.createElement("input");
      name.type = "text";
      name.className = "api-header-row__name";
      name.placeholder = "请求头名称，如 Authorization";
      name.autocomplete = "off";
      name.spellcheck = false;
      name.value = entry.name;
      const value = document.createElement("input");
      value.type = "password";
      value.className = "api-header-row__value";
      value.placeholder = "值，如 Bearer <token>";
      value.autocomplete = "off";
      value.spellcheck = false;
      value.value = entry.value;
      fields.append(name, value);

      const reveal = document.createElement("button");
      reveal.type = "button";
      reveal.className = "api-header-row__reveal";
      reveal.setAttribute("aria-pressed", "false");
      reveal.textContent = "显示";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "api-header-row__remove";
      remove.textContent = "×";

      const error = document.createElement("p");
      error.className = "api-header-row__error";
      error.setAttribute("role", "alert");
      error.hidden = true;

      const sync = (evaluation = latestEvaluation) => {
        const message = validateEntry(entry) || evaluation?.reasonById?.get(entry.id) || "";
        const overBudget = Boolean(evaluation?.overBudgetIds?.has(entry.id));
        row.classList.toggle("is-invalid", Boolean(message));
        row.classList.toggle("is-over-budget", overBudget);
        error.hidden = !message;
        error.textContent = message;
        name.setAttribute("aria-invalid", String(Boolean(message)));
        value.setAttribute("aria-invalid", String(Boolean(message)));
        const labelText = entry.name || "请求头";
        enabled.setAttribute("aria-label", `启用请求头 ${labelText}`);
        remove.setAttribute("aria-label", `删除请求头 ${labelText}`);
        reveal.setAttribute("aria-label", value.type === "password" ? "显示请求头值" : "隐藏请求头值");
        row.classList.toggle("is-sensitive", SENSITIVE_HEADER.test(entry.name));
      };

      name.addEventListener("input", () => {
        state.updateEntry(entry.id, { name: name.value });
      });
      value.addEventListener("input", () => {
        state.updateEntry(entry.id, { value: value.value });
      });
      enabled.addEventListener("change", () => {
        state.updateEntry(entry.id, { enabled: enabled.checked });
      });
      reveal.addEventListener("click", () => {
        value.type = value.type === "password" ? "text" : "password";
        reveal.setAttribute("aria-pressed", String(value.type === "text"));
        reveal.textContent = value.type === "text" ? "隐藏" : "显示";
        sync();
      });
      remove.addEventListener("click", () => {
        state.removeEntry(entry.id);
        renderRows();
      });

      row.append(enableWrap, fields, reveal, remove, error);
      rowSyncs.push(sync);
      sync(latestEvaluation);
      return row;
    }

    function renderRows() {
      list.replaceChildren();
      rowSyncs = [];
      if (!state.entries.length) {
        const empty = document.createElement("p");
        empty.className = "api-headers__empty";
        empty.textContent = "还没有自定义请求头。";
        list.append(empty);
      } else {
        for (const entry of state.entries) list.append(buildRow(entry));
      }
      refreshSummary();
    }

    function applyPreset(name) {
      const existing = state.entries.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
      if (existing) {
        focusRow(existing.id, "value");
        return;
      }
      const entry = state.addEntry({ name, value: "" });
      if (!entry) return;
      renderRows();
      focusRow(entry.id, "value");
    }

    addButton.addEventListener("click", () => {
      const entry = state.addEntry();
      if (!entry) return;
      renderRows();
      focusRow(entry.id, "name");
    });
    clearButton.addEventListener("click", () => {
      state.clear();
      renderRows();
    });
    toggle.addEventListener("click", () => {
      const next = panel.hidden;
      panel.hidden = !next;
      toggle.setAttribute("aria-expanded", String(next));
    });

    const onKeyDown = (event) => {
      if (event.key !== "Escape" || panel.hidden) return;
      if (!panel.contains(event.target)) return;
      event.preventDefault();
      panel.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      toggle.focus({ preventScroll: true });
    };
    element.addEventListener("keydown", onKeyDown);

    const unsubscribe = state.subscribe(refreshSummary);
    element.append(label, toggle, panel);
    panel.append(notice, budgetNotice, list, actions);
    renderRows();

    return {
      element,
      expand() {
        panel.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
      },
      collapse() {
        panel.hidden = true;
        toggle.setAttribute("aria-expanded", "false");
      },
      destroy() {
        unsubscribe();
        element.removeEventListener("keydown", onKeyDown);
      }
    };
  }

  return {
    STORAGE_PREFIX,
    MAX_HEADERS,
    MAX_NAME_LENGTH,
    MAX_VALUE_LENGTH,
    MAX_TOTAL_BYTES,
    createState,
    createEditor,
    validateEntry,
    evaluateEntries,
    toRequestHeaders,
    toPlainHeaders,
    mergeHeaders,
    mergeRequestHeaders,
    replaceRequestHeaders
  };
});
