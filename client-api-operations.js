/* API 接口切换、Base URL 与调试历史抽屉；localStorage 不可用时自动降级。 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(root);
  else root.DocsKitApiOperations = factory(root);
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";

  const headerTools = root.DocsKitApiHeaders || (typeof require === "function" ? require("./client-api-headers") : null);

  const MAX_BODY_BYTES = 256 * 1024;
  const MAX_BODY_CHARS = MAX_BODY_BYTES;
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
  // 凭据类请求头、响应头与查询参数不写入 localStorage；同时结合 OpenAPI securitySchemes 动态补充。
  const SENSITIVE_HEADER = /(?:^|[-_])(?:authorization|proxy-authorization|www-authenticate|proxy-authenticate|cookie|set-cookie2?|auth|token|secret|api-?key|key|session|credential|password|passwd|signature|sig|jwt|bearer|csrf|xsrf)(?:$|[-_])/i;
  const SENSITIVE_QUERY_PARAM = /(?:^|[-_])(?:token|access_?token|id_?token|refresh_?token|api_?key|apikey|key|secret|auth|password|passwd|pwd|sig|signature|credential|session|jwt|client_?secret|code)(?:$|[-_])/i;
  const SENSITIVE_RESPONSE_BODY_KEY = /^(?:access_?token|refresh_?token|id_?token|client_?secret|private_?key|secret_?key|api_?key|apikey|password|passwd|session_?token|auth_?token|jwt)$/i;
  const HISTORY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8.5M3 3v5.5h5.5M12 7v5l3 2"/></svg>';
  const COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="1.5" /><path d="M5 16V5a1 1 0 0 1 1-1h11" /></svg>';

  function utf8ByteLength(window, text) {
    const Encoder = window?.TextEncoder || globalThis.TextEncoder;
    const value = String(text ?? "");
    if (Encoder) return new Encoder().encode(value).length;
    return value.length;
  }

  function extractSecurityPolicy(spec) {
    const headerNames = new Set();
    const queryNames = new Set();
    const cookieNames = new Set();
    const schemes = {
      ...(spec?.securityDefinitions && typeof spec.securityDefinitions === "object" ? spec.securityDefinitions : {}),
      ...(spec?.components?.securitySchemes && typeof spec.components.securitySchemes === "object" ? spec.components.securitySchemes : {})
    };
    for (const scheme of Object.values(schemes)) {
      if (!scheme || typeof scheme !== "object") continue;
      if (scheme.type === "apiKey" && typeof scheme.name === "string" && scheme.name.trim()) {
        const name = scheme.name.trim().toLowerCase();
        if (scheme.in === "header") headerNames.add(name);
        else if (scheme.in === "query") queryNames.add(name);
        else if (scheme.in === "cookie") cookieNames.add(name);
      }
    }
    return { headerNames, queryNames, cookieNames };
  }

  function isSensitiveHeader(name, policy) {
    const lower = String(name || "").trim().toLowerCase();
    if (!lower) return false;
    return SENSITIVE_HEADER.test(lower) || Boolean(policy?.headerNames?.has(lower));
  }

  function isSensitiveQueryParam(name, policy) {
    const lower = String(name || "").trim().toLowerCase();
    if (!lower) return false;
    return SENSITIVE_QUERY_PARAM.test(lower) || Boolean(policy?.queryNames?.has(lower));
  }

  function sanitizeUrl(rawUrl, window, policy) {
    let parsed;
    try { parsed = new URL(rawUrl, window.location.href); } catch { return { url: String(rawUrl || ""), path: String(rawUrl || ""), hasSensitiveQuery: false }; }
    let hasSensitiveQuery = Boolean(parsed.username || parsed.password);
    parsed.username = "";
    parsed.password = "";
    if (parsed.search) {
      const sanitizedParams = [];
      for (const [key, value] of parsed.searchParams.entries()) {
        if (isSensitiveQueryParam(key, policy)) {
          hasSensitiveQuery = true;
          sanitizedParams.push(`${encodeURIComponent(key)}=REDACTED`);
        } else {
          sanitizedParams.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
        }
      }
      parsed.search = sanitizedParams.length ? `?${sanitizedParams.join("&")}` : "";
    }
    return {
      url: parsed.href,
      path: `${parsed.pathname}${parsed.search}`,
      hasSensitiveQuery
    };
  }

  function containsSensitivePayloadField(value, depth = 0) {
    if (depth > 4 || !value || typeof value !== "object") return false;
    if (Array.isArray(value)) {
      for (let index = 0; index < Math.min(value.length, 20); index += 1) {
        if (containsSensitivePayloadField(value[index], depth + 1)) return true;
      }
      return false;
    }
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_RESPONSE_BODY_KEY.test(key) && entry !== null && entry !== undefined && entry !== "") return true;
      if (containsSensitivePayloadField(entry, depth + 1)) return true;
    }
    return false;
  }

  function operationHasSecurity(spec, method, pathname) {
    if (!spec || typeof spec !== "object") return false;
    const paths = spec.paths && typeof spec.paths === "object" ? spec.paths : null;
    if (paths && pathname) {
      const normalizedMethod = String(method || "GET").toLowerCase();
      for (const [opPath, pathItem] of Object.entries(paths)) {
        if (!pathItem || typeof pathItem !== "object" || !pathItem[normalizedMethod]) continue;
        const regex = new RegExp(`^${opPath.split(/(\{[^{}]+\})/).map((p) => (p.startsWith("{") && p.endsWith("}") ? "[^/]+" : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("")}$`);
        if (!pathname.endsWith(opPath) && !regex.test(pathname)) continue;
        const op = pathItem[normalizedMethod];
        if (Array.isArray(op.security)) return op.security.some((item) => item && Object.keys(item).length > 0);
        break;
      }
    }
    return Array.isArray(spec.security) && spec.security.some((item) => item && Object.keys(item).length > 0);
  }

  function resolveOperationDefaultBase(spec, method, opPath, window, fallbackBase) {
    const pathItem = opPath && spec?.paths && typeof spec.paths === "object" ? spec.paths[opPath] : null;
    const op = method && pathItem && typeof pathItem === "object" ? pathItem[String(method).toLowerCase()] : null;
    const servers = (Array.isArray(op?.servers) && op.servers.length)
      ? op.servers
      : ((Array.isArray(pathItem?.servers) && pathItem.servers.length)
        ? pathItem.servers
        : (Array.isArray(spec?.servers) && spec.servers.length ? spec.servers : null));
    if (!servers) return fallbackBase;
    const server = servers[0];
    const variables = server?.variables && typeof server.variables === "object" ? server.variables : {};
    const raw = server && typeof server.url === "string" ? server.url : "/";
    const resolved = raw.replace(/\{([^{}]+)\}/g, (match, name) => {
      const variable = variables[name];
      return variable && typeof variable.default === "string" ? variable.default : match;
    });
    try { return new URL(resolved, window.location.href).href.replace(/\/$/, ""); }
    catch { return fallbackBase; }
  }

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
    // 最新记录在前；按条数和 UTF-8 序列化总字节双重限制，避免多字节内容超出存储预算。
    const entries = [record, ...readHistory(window)].slice(0, MAX_HISTORY_ENTRIES);
    while (entries.length > 1 && utf8ByteLength(window, JSON.stringify(entries)) > MAX_TOTAL_BYTES) {
      entries.pop();
    }
    writeHistory(window, entries);
    return entries;
  }

  function clearHistory(window) {
    const storage = readStorage(window);
    if (!storage) return;
    try { storage.removeItem(HISTORY_STORAGE_KEY); } catch { /* 忽略访问异常 */ }
  }

  // 在不拆断多字节 UTF-8 序列的前提下确定可完整解码的安全截断长度。
  function trimIncompleteUtf8Tail(bytes) {
    let end = bytes.length;
    if (end === 0) return bytes;
    let index = end - 1;
    let continuations = 0;
    while (index >= 0 && (bytes[index] & 0xc0) === 0x80 && continuations < 3) {
      continuations += 1;
      index -= 1;
    }
    if (index < 0) return bytes.subarray(0, 0);
    const lead = bytes[index];
    let expected = 1;
    if ((lead & 0x80) === 0) expected = 1;
    else if ((lead & 0xe0) === 0xc0) expected = 2;
    else if ((lead & 0xf0) === 0xe0) expected = 3;
    else if ((lead & 0xf8) === 0xf0) expected = 4;
    else return bytes.subarray(0, index);
    if (continuations + 1 < expected) return bytes.subarray(0, index);
    return bytes;
  }

  // 响应体可能很大，按 UTF-8 编码字节读取上限内的完整字符，并及时取消多余的流。
  async function readLimitedText(response, limitBytes) {
    if (!response.body || typeof response.body.getReader !== "function") return { text: "", truncated: false };
    const Decoder = globalThis.TextDecoder;
    if (!Decoder) return { text: "", truncated: false };
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    let truncated = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const part = value instanceof Uint8Array ? value : new Uint8Array(value);
        if (totalBytes + part.byteLength > limitBytes) {
          const remaining = Math.max(0, limitBytes - totalBytes);
          if (remaining > 0) {
            chunks.push(part.subarray(0, remaining));
            totalBytes += remaining;
          }
          truncated = true;
          break;
        }
        chunks.push(part);
        totalBytes += part.byteLength;
      }
    } finally {
      // 取消剩余流即可，不等待取消完成，避免上游迟迟不响应时拖住结果记录。
      if (truncated) void reader.cancel().catch(() => {});
    }
    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const safeBytes = truncated ? trimIncompleteUtf8Tail(combined) : combined;
    const text = new Decoder("utf-8").decode(safeBytes);
    return { text, truncated };
  }

  async function recordResponse(window, options) {
    const { documentPath, method, url, status, statusText, headers, requestHeaders, response, durationMs, spec, securityPolicy } = options;
    const policy = securityPolicy || extractSecurityPolicy(spec);
    const sanitized = sanitizeUrl(url, window, policy);
    const rawRequestHeaders = Array.isArray(requestHeaders) ? requestHeaders : [];
    const hadSensitiveRequestHeader = rawRequestHeaders.some(([name]) => isSensitiveHeader(name, policy));
    const requestEntries = rawRequestHeaders.filter(([name]) => !isSensitiveHeader(name, policy));

    const rawResponseHeaders = [];
    if (headers?.forEach) headers.forEach((value, name) => rawResponseHeaders.push([name, value]));
    const hadSensitiveResponseHeader = rawResponseHeaders.some(([name, value]) => {
      if (isSensitiveHeader(name, policy)) return true;
      if (/^cache-control$/i.test(String(name)) && /\b(?:no-store|private)\b/i.test(String(value))) return true;
      return false;
    });
    const responseEntries = rawResponseHeaders.filter(([name]) => !isSensitiveHeader(name, policy));

    let pathname = "";
    try { pathname = new URL(url, window.location.href).pathname; } catch { pathname = ""; }
    const requiresSecurity = operationHasSecurity(spec, method, pathname);
    let bodyRedacted = hadSensitiveRequestHeader || sanitized.hasSensitiveQuery || hadSensitiveResponseHeader || requiresSecurity;

    const clone = typeof response?.clone === "function" ? response.clone() : null;
    if (!clone) return null;

    let text = "";
    let truncated = false;
    if (bodyRedacted) {
      if (clone.body && typeof clone.body.cancel === "function") void clone.body.cancel().catch(() => {});
    } else {
      const read = await readLimitedText(clone, MAX_BODY_BYTES);
      text = read.text;
      truncated = read.truncated;
      // 非认证响应的 JSON 中若出现显式 token/secret/password 等凭据字段，同样默认不持久化正文。
      if (text && /^\s*[\[{]/.test(text)) {
        try {
          if (containsSensitivePayloadField(JSON.parse(text))) {
            text = "";
            truncated = false;
            bodyRedacted = true;
          }
        } catch { /* 非有效 JSON 保持普通响应处理 */ }
      }
    }

    const record = {
      documentPath: documentPath || "",
      method: String(method || "GET").toUpperCase(),
      url: sanitized.url,
      path: sanitized.path,
      status: Number(status) || 0,
      statusText: String(statusText || ""),
      durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
      savedAt: Date.now(),
      requestHeaders: requestEntries,
      headers: responseEntries,
      body: text,
      truncated,
      ...(bodyRedacted ? { bodyRedacted: true } : {})
    };
    addHistory(window, record);
    return record;
  }

  function formatHeaders(headers) {
    return (headers || []).map(([name, value]) => `${name}: ${value}`).join("\n") || "无";
  }

  // 响应体是 JSON 时按缩进展示；敏感响应未持久化时展示明确提示；非 JSON 保持原文。
  function formatBody(record) {
    if (record.bodyRedacted) return "已省略：该请求包含认证信息或敏感响应，默认不持久化响应体。";
    const text = String(record.body || "");
    const contentType = (record.headers || []).find(([name]) => /^content-type$/i.test(name))?.[1] || "";
    if (!/json/i.test(contentType) && !/^\s*[\[{]/.test(text)) return text;
    try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
  }

  function create({ window, container, toolbarHost, documentPath, spec, baseUrlState, headerState, defaultBaseUrl, allowedOrigins }) {
    // 浏览器与 JSDOM 测试都通过传入的 window 访问文档对象。
    const document = window.document;
    const baseState = baseUrlState || { value: "" };
    const origins = allowedOrigins instanceof Set ? allowedOrigins : new Set([window.location.origin]);
    const fallbackBase = defaultBaseUrl || window.location.origin;
    const securityPolicy = extractSecurityPolicy(spec);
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
    let baseUrlField = null;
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
        const section = block.closest(".opblock-tag-section");
        const tagNode = section?.querySelector(".opblock-tag");
        const tag = (tagNode?.dataset?.tag || tagNode?.textContent || "").trim();
        return method && path ? { block, method, path, tag, key: `${method} ${path}` } : null;
      }).filter(Boolean);
    }

    function uniqueOperations(rows) {
      const byKey = new Map();
      for (const row of rows) {
        const existing = byKey.get(row.key);
        if (existing) {
          if (row.tag && !existing.tags.includes(row.tag)) existing.tags.push(row.tag);
          continue;
        }
        byKey.set(row.key, {
          key: row.key,
          method: row.method,
          path: row.path,
          tags: row.tag ? [row.tag] : []
        });
      }
      return Array.from(byKey.values());
    }

    function syncOperationVisibility() {
      const rows = operationRows();
      if (!rows.length) return;
      if (!selected || !rows.some((row) => row.key === selected)) {
        selected = rows[0].key;
      }
      // 同一逻辑操作属于多个标签时，只展示主调试入口，避免页面出现多个重复面板。
      let shownPrimary = false;
      for (const row of rows) {
        const visible = row.key === selected && !shownPrimary;
        if (visible) shownPrimary = true;
        const shouldHide = !visible;
        if (row.block.hidden !== shouldHide) row.block.hidden = shouldHide;
      }
      // 只显示包含当前可见接口的分组标题。
      container.querySelectorAll(".opblock-tag-section").forEach((section) => {
        const shouldHide = !Array.from(section.querySelectorAll(".opblock")).some((block) => !block.hidden);
        if (section.hidden !== shouldHide) section.hidden = shouldHide;
      });
    }

    function syncOperationServerDefault() {
      const activeOp = operations.find((item) => item.key === selected) || operations[0] || null;
      const effectiveDefault = activeOp
        ? resolveOperationDefaultBase(spec, activeOp.method, activeOp.path, window, fallbackBase)
        : fallbackBase;
      baseState.operation = activeOp ? { method: activeOp.method, path: activeOp.path, key: activeOp.key } : null;
      baseState.operationDefaultBase = effectiveDefault;
      baseUrlField?.__syncDefault?.(effectiveDefault);
    }

    function applySelection(key) {
      const valid = operations.find((item) => item.key === key) || operations[0];
      selected = valid ? valid.key : key;
      syncOperationVisibility();
      syncOperationServerDefault();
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

      // 上次保存的地址可能因合同变化不再被允许，初始化时静默回退到当前操作默认服务器。
      let currentDefaultBase = fallbackBase;
      const saved = normalizeBaseUrl(readStoredBaseUrl(window), window);
      if (saved && origins.has(new URL(saved).origin)) baseState.value = saved;
      else baseState.value = "";
      input.value = baseState.value || currentDefaultBase;

      const syncDefault = (nextDefault) => {
        currentDefaultBase = nextDefault || fallbackBase;
        input.placeholder = currentDefaultBase;
        if (!baseState.value) input.value = currentDefaultBase;
      };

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
          input.placeholder = currentDefaultBase;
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
      field.__syncDefault = syncDefault;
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
        if (operation.tags?.length) item.dataset.tags = operation.tags.join(", ");
        const label = document.createElement("span");
        label.className = "api-menu__label";
        label.textContent = `${operation.method} ${operation.path}`;
        item.append(label);
        if (operation.tags?.length > 1) {
          const tags = document.createElement("span");
          tags.className = "api-menu__tags";
          tags.textContent = ` [${operation.tags.join(", ")}]`;
          item.append(tags);
          item.title = `所属标签：${operation.tags.join(", ")}`;
        }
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
        trigger.title = operation?.tags?.length > 1 ? `所属标签：${operation.tags.join(", ")}` : "";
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
      operations = uniqueOperations(rows);
      switcher = document.createElement("div");
      switcher.className = "api-operation-switcher";
      operationField = buildOperationField();
      baseUrlField = buildBaseUrl();
      switcher.append(operationField, baseUrlField);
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
        // Swagger UI 会在每次执行或状态更新后重建摘要、接口节点与响应体；幂等同步当前筛选与装饰。
        observer = new window.MutationObserver(() => {
          syncOperationVisibility();
          operationField?.__sync?.();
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
      baseUrlField = null;
      operations = [];
      selected = "";
    }

    return {
      start,
      unmount,
      recordResponse: async (payload) => {
        const record = await recordResponse(window, { spec, securityPolicy, ...payload });
        if (drawer && !drawer.root.hidden) renderHistoryList();
        return record;
      }
    };
  }

  return {
    create,
    recordResponse,
    readHistory,
    addHistory,
    clearHistory,
    extractSecurityPolicy,
    HISTORY_STORAGE_KEY,
    MAX_BODY_BYTES,
    MAX_BODY_CHARS,
    MAX_TOTAL_BYTES
  };
});
