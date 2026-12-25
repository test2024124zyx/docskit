/* 个人批注：选中正文文字添加本机笔记，高亮与列表仅保存在 localStorage，不上传服务端。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitAnnotation = api;
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";

  const STORAGE_KEY = "docs-annotations";
  const STORE_VERSION = 1;
  const MAX_ANNOTATIONS_PER_DOCUMENT = 200;
  const MAX_ANNOTATIONS_TOTAL = 1000;
  const MAX_NOTE_LENGTH = 2000;
  const MAX_QUOTE_LENGTH = 2000;
  // 锚点保存选区前后各 32 个字符，文档更新后用于消歧和重新定位。
  const ANCHOR_CONTEXT_LENGTH = 32;
  // 上下文至少连续匹配 4 个字符才给予部分匹配分，避免短巧合误判。
  const PARTIAL_CONTEXT_LENGTH = 4;
  const MAX_ANCHOR_CANDIDATES = 200;
  const POSITION_MARGIN = 8;
  const FLASH_DURATION = 1600;
  const ARIA_SUMMARY_LENGTH = 40;
  const DATE_LOCALE = "zh-CN";
  // 代码、图表、链接和表单等区域不参与批注，避免破坏语法高亮与交互。
  const EXCLUDED_SELECTOR = ".code-block, pre, code, .markdown-diagram, .api-reference, .doc-meta, button, a, input, textarea, select, .annotation-toolbar, .annotation-editor, .annotation-panel, .annotation-highlight";

  let configuredScope = "";
  let state = null;
  let toolbar = null;
  let toolbarButton = null;
  let editor = null;
  let editorQuote = null;
  let editorInput = null;
  let editorCount = null;
  let editorError = null;
  let editorSave = null;
  let editorDelete = null;
  let editorOutsideHandler = null;
  let editorEscapeHandler = null;
  let panel = null;
  let panelList = null;
  let panelCount = null;
  let panelNotice = null;
  let panelTrigger = null;
  let panelPath = "";
  let panelOutsideHandler = null;
  let panelEscapeHandler = null;
  let pendingAnchor = null;
  let toolbarAnchor = null;
  let editingId = null;
  let editorReturnFocus = null;
  let flashTimer = null;
  let persistenceFailed = false;

  function element(tag, className) {
    const node = root.document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function icon(name, className) {
    return root.iconSvg ? root.iconSvg(name, className) : "";
  }

  function generateId() {
    if (root.crypto?.randomUUID) return root.crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function clampText(value, maxLength) {
    const text = String(value ?? "");
    return text.length > maxLength ? text.slice(0, maxLength) : text;
  }

  function summarize(value) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text.length > ARIA_SUMMARY_LENGTH ? `${text.slice(0, ARIA_SUMMARY_LENGTH)}…` : text || "批注";
  }

  function formatDate(timestamp) {
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(DATE_LOCALE);
  }

  // ---------- 存储与站点分区 ----------

  function normalizeSiteScope(value) {
    const raw = String(value || "").trim().replace(/\\/g, "/").split(/[?#]/)[0];
    if (!raw || raw === "/") return "/";
    const cleaned = raw.replace(/^\/+|\/+$/g, "");
    return cleaned ? `/${cleaned}/` : "/";
  }

  function inferScopeFromLocation(documentPath) {
    try {
      const staticEl = root.document?.getElementById?.("docskit-static-data");
      if (staticEl?.textContent) {
        const parsed = JSON.parse(staticEl.textContent);
        if (typeof parsed?.staticBuild?.base === "string" && parsed.staticBuild.base.trim()) {
          return normalizeSiteScope(parsed.staticBuild.base);
        }
      }
    } catch { /* 忽略无效静态数据 */ }
    const pathname = String(root.location?.pathname || "/");
    if (pathname === "/" || pathname === "/index.html") return "/";
    const normalizedDoc = String(documentPath || state?.path || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (normalizedDoc) {
      const withoutExt = normalizedDoc.replace(/\.(?:md|markdown)$/i, "");
      const htmlPath = withoutExt.toLowerCase() === "index" ? `${normalizedDoc}.html` : `${withoutExt}.html`;
      let decodedPath = pathname;
      try { decodedPath = decodeURIComponent(pathname); } catch { /* 保留原路径 */ }
      for (const suffix of [`/${htmlPath}`, `/${normalizedDoc}`]) {
        if (decodedPath.toLowerCase().endsWith(suffix.toLowerCase())) {
          const prefix = decodedPath.slice(0, decodedPath.length - suffix.length);
          return normalizeSiteScope(prefix || "/");
        }
      }
    }
    const dir = pathname.endsWith("/") ? pathname : pathname.slice(0, pathname.lastIndexOf("/") + 1);
    return normalizeSiteScope(dir || "/");
  }

  function getSiteScope(documentPath) {
    if (configuredScope) return configuredScope;
    if (typeof root.DocsKitSiteScope === "string" && root.DocsKitSiteScope.trim()) {
      return normalizeSiteScope(root.DocsKitSiteScope);
    }
    return inferScopeFromLocation(documentPath);
  }

  function setSiteScope(scope) {
    configuredScope = scope ? normalizeSiteScope(scope) : "";
    return getSiteScope();
  }

  function storageKey(documentPath) {
    const scope = getSiteScope(documentPath);
    // 根站点保持历史键名兼容，非根子路径站点按规范化基路径严格隔离，避免不同站点数据串库。
    return scope === "/" ? STORAGE_KEY : `${STORAGE_KEY}:${scope}`;
  }

  function isValidAnnotation(item) {
    return Boolean(item)
      && typeof item.id === "string"
      && typeof item.path === "string"
      && typeof item.quote === "string"
      && item.quote.length > 0
      && typeof item.note === "string"
      && Number.isInteger(item.start)
      && Number.isInteger(item.end)
      && item.end > item.start;
  }

  function readItemsFromKey(key) {
    try {
      const raw = root.localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed.items) ? parsed.items : [];
      return items.filter(isValidAnnotation);
    } catch { return []; }
  }

  function readItems(documentPath) {
    return readItemsFromKey(storageKey(documentPath));
  }

  function listLegacyAnnotations(pathName) {
    const items = readItemsFromKey(STORAGE_KEY);
    return (typeof pathName === "string" ? items.filter((item) => item.path === pathName) : items)
      .map((item) => ({ ...item }));
  }

  function writeItems(items, documentPath) {
    try {
      root.localStorage.setItem(storageKey(documentPath), JSON.stringify({ version: STORE_VERSION, items }));
      persistenceFailed = false;
      return true;
    } catch {
      // 隐私模式或容量不足时保留当前页面内的批注效果。
      persistenceFailed = true;
      return false;
    }
  }

  function listAnnotations(pathName) {
    return readItems(pathName)
      .filter((item) => item.path === pathName)
      .map((item) => ({ ...item }));
  }

  function addAnnotation(entry) {
    if (!entry || typeof entry.path !== "string") return null;
    const quote = clampText(entry.quote, MAX_QUOTE_LENGTH);
    const note = clampText(entry.note, MAX_NOTE_LENGTH).trim();
    if (!quote.trim() || !note) return null;
    if (!Number.isInteger(entry.start) || !Number.isInteger(entry.end) || entry.start < 0 || entry.end <= entry.start) return null;
    const items = readItems(entry.path);
    if (items.filter((item) => item.path === entry.path).length >= MAX_ANNOTATIONS_PER_DOCUMENT) return null;
    if (items.length >= MAX_ANNOTATIONS_TOTAL) return null;
    const now = Date.now();
    const annotation = {
      id: generateId(),
      path: entry.path,
      quote,
      prefix: clampText(entry.prefix, ANCHOR_CONTEXT_LENGTH),
      suffix: clampText(entry.suffix, ANCHOR_CONTEXT_LENGTH),
      start: entry.start,
      end: entry.end,
      note,
      createdAt: now,
      updatedAt: now
    };
    items.push(annotation);
    writeItems(items, entry.path);
    if (state && state.path === annotation.path) {
      // 写入失败时仍把新批注加入当前页状态，保证本页立即可见。
      state.annotations.push(annotation);
      applyHighlights();
      refreshActions();
      renderPanel();
    }
    return annotation;
  }

  function updateAnnotation(id, note) {
    const text = clampText(note, MAX_NOTE_LENGTH).trim();
    if (!id || !text) return null;
    const items = readItems();
    let target = items.find((item) => item.id === id) || null;
    if (target) {
      target.note = text;
      target.updatedAt = Date.now();
      writeItems(items, target.path);
    }
    const local = state?.annotations.find((item) => item.id === id) || null;
    if (local) {
      local.note = text;
      local.updatedAt = Date.now();
    }
    if (!target && !local) return null;
    if (state?.root) {
      applyHighlights();
      renderPanel();
    }
    return local || target;
  }

  function removeAnnotation(id) {
    if (!id) return false;
    const items = readItems();
    const stored = items.some((item) => item.id === id);
    const local = Boolean(state?.annotations.some((item) => item.id === id));
    if (!stored && !local) return false;
    const next = items.filter((item) => item.id !== id);
    if (stored) writeItems(next);
    if (state) {
      state.annotations = state.annotations.filter((item) => item.id !== id);
      state.unresolved.delete(id);
      applyHighlights();
      refreshActions();
      renderPanel();
    }
    return true;
  }

  // ---------- 文本锚点 ----------

  function buildTextIndex(rootElement) {
    const walker = root.document.createTreeWalker(rootElement, 4);
    const nodes = [];
    let text = "";
    let node = walker.nextNode();
    while (node) {
      const value = node.nodeValue || "";
      nodes.push({ node, start: text.length });
      text += value;
      node = walker.nextNode();
    }
    return { nodes, text };
  }

  function offsetFromRoot(rootElement, container, offset) {
    const range = root.document.createRange();
    range.selectNodeContents(rootElement);
    range.setEnd(container, offset);
    return range.toString().length;
  }

  function isExcludedRange(range) {
    const startElement = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const endElement = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
    if (!startElement || !endElement) return true;
    if (startElement.closest?.(EXCLUDED_SELECTOR) || endElement.closest?.(EXCLUDED_SELECTOR)) return true;
    try {
      return Boolean(range.cloneContents().querySelector?.(EXCLUDED_SELECTOR));
    } catch { return true; }
  }

  function createAnchorFromRange(range) {
    if (!state?.root || !range || range.collapsed) return null;
    if (!state.root.contains(range.commonAncestorContainer)) return null;
    if (isExcludedRange(range)) return null;
    const quote = range.toString();
    if (!quote.trim() || quote.length > MAX_QUOTE_LENGTH) return null;
    const index = buildTextIndex(state.root);
    const start = offsetFromRoot(state.root, range.startContainer, range.startOffset);
    const end = offsetFromRoot(state.root, range.endContainer, range.endOffset);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) return null;
    return {
      path: state.path,
      quote,
      prefix: index.text.slice(Math.max(0, start - ANCHOR_CONTEXT_LENGTH), start),
      suffix: index.text.slice(end, end + ANCHOR_CONTEXT_LENGTH),
      start,
      end
    };
  }

  function commonPrefixLength(left, right) {
    const limit = Math.min(left.length, right.length);
    let index = 0;
    while (index < limit && left[index] === right[index]) index += 1;
    return index;
  }

  function commonSuffixLength(left, right) {
    const limit = Math.min(left.length, right.length);
    let index = 0;
    while (index < limit && left[left.length - 1 - index] === right[right.length - 1 - index]) index += 1;
    return index;
  }

  function isRangeInExcludedArea(index, start, end) {
    if (!index || !Array.isArray(index.nodes)) return false;
    for (const entry of index.nodes) {
      const length = (entry.node.nodeValue || "").length;
      if (!length) continue;
      const nodeEnd = entry.start + length;
      if (nodeEnd <= start) continue;
      if (entry.start >= end) break;
      const parent = entry.node.parentElement;
      if (!parent || parent.closest?.(EXCLUDED_SELECTOR)) return true;
    }
    return false;
  }

  function scoreContext(text, annotation, start) {
    let score = 0;
    const prefix = annotation.prefix || "";
    const suffix = annotation.suffix || "";
    if (prefix) {
      const before = text.slice(Math.max(0, start - prefix.length), start);
      if (before === prefix) score += 6;
      else if (commonSuffixLength(before, prefix) >= PARTIAL_CONTEXT_LENGTH) score += 2;
    }
    if (suffix) {
      const after = text.slice(start + annotation.quote.length, start + annotation.quote.length + suffix.length);
      if (after === suffix) score += 6;
      else if (commonPrefixLength(after, suffix) >= PARTIAL_CONTEXT_LENGTH) score += 2;
    }
    return score;
  }

  function locateAnnotation(index, annotation) {
    const text = typeof index === "string" ? index : (index?.text || "");
    const quote = annotation.quote;
    if (!quote) return null;
    const targetStart = Number.isInteger(annotation.start) ? annotation.start : 0;
    const candidateOffsets = new Set();
    // 始终优先纳入原始精确偏移，避免重复引文超过 200 处时漏掉原始位置。
    if (targetStart >= 0 && text.slice(targetStart, targetStart + quote.length) === quote) {
      candidateOffsets.add(targetStart);
    }
    const halfBudget = Math.floor(MAX_ANCHOR_CANDIDATES / 2);
    // 围绕原始偏移向前后扩展扫描，覆盖文档前部增删导致偏移移动的场景。
    let forward = text.indexOf(quote, Math.max(0, targetStart + 1));
    let forwardCount = 0;
    while (forward !== -1 && forwardCount < halfBudget) {
      candidateOffsets.add(forward);
      forward = text.indexOf(quote, forward + 1);
      forwardCount += 1;
    }
    let backward = targetStart > 0 ? text.lastIndexOf(quote, Math.min(text.length, targetStart - 1)) : -1;
    let backwardCount = 0;
    while (backward !== -1 && backwardCount < halfBudget) {
      candidateOffsets.add(backward);
      backward = backward > 0 ? text.lastIndexOf(quote, backward - 1) : -1;
      backwardCount += 1;
    }
    // 兜底从文档开头收集少量候选，应对文档大幅删减使原偏移远离正文末尾的情况。
    let head = text.indexOf(quote);
    let headCount = 0;
    while (head !== -1 && headCount < halfBudget) {
      candidateOffsets.add(head);
      head = text.indexOf(quote, head + 1);
      headCount += 1;
    }
    const validCandidates = [];
    for (const start of candidateOffsets) {
      // 恢复阶段与创建阶段遵守相同的交互区域约束，不得包裹链接或代码区域。
      if (typeof index !== "string" && isRangeInExcludedArea(index, start, start + quote.length)) continue;
      validCandidates.push({
        start,
        contextScore: scoreContext(text, annotation, start),
        exactOffset: start === targetStart,
        distance: Math.abs(start - targetStart)
      });
    }
    if (!validCandidates.length) return null;
    validCandidates.sort((left, right) => {
      if (right.contextScore !== left.contextScore) return right.contextScore - left.contextScore;
      if (left.exactOffset !== right.exactOffset) return left.exactOffset ? -1 : 1;
      return left.distance - right.distance;
    });
    const best = validCandidates[0];
    // 当原位置已失效、全文存在多处相同引文且没有任何上下文匹配时，判定为歧义失效而非错挂到无关段落。
    if (!best.exactOffset && best.contextScore === 0 && validCandidates.length > 1) return null;
    return { start: best.start, end: best.start + quote.length };
  }

  function locateTextPosition(nodes, offset, isEnd) {
    for (const entry of nodes) {
      const length = (entry.node.nodeValue || "").length;
      if (!length) continue;
      if (!isEnd && offset >= entry.start && offset < entry.start + length) return { entry, local: offset - entry.start };
      if (isEnd && offset > entry.start && offset <= entry.start + length) return { entry, local: offset - entry.start };
    }
    return null;
  }

  function wrapTextNode(textNode, annotation) {
    const mark = root.document.createElement("mark");
    mark.className = "annotation-highlight";
    mark.dataset.annotationId = annotation.id;
    mark.tabIndex = 0;
    mark.setAttribute("role", "button");
    mark.setAttribute("aria-label", `批注：${summarize(annotation.note)}`);
    textNode.parentNode.insertBefore(mark, textNode);
    mark.appendChild(textNode);
  }

  function wrapSegment(textNode, start, end, annotation) {
    if (end <= start) return;
    const length = (textNode.nodeValue || "").length;
    if (start === 0 && end >= length) {
      wrapTextNode(textNode, annotation);
      return;
    }
    const target = start > 0 ? textNode.splitText(start) : textNode;
    const targetLength = (target.nodeValue || "").length;
    if (end - start < targetLength) target.splitText(end - start);
    wrapTextNode(target, annotation);
  }

  function wrapRange(index, start, end, annotation) {
    const startPosition = locateTextPosition(index.nodes, start, false);
    const endPosition = locateTextPosition(index.nodes, end, true);
    if (!startPosition || !endPosition) return;
    const startIndex = index.nodes.indexOf(startPosition.entry);
    const endIndex = index.nodes.indexOf(endPosition.entry);
    if (startIndex < 0 || endIndex < startIndex) return;
    // 从后往前拆分文本节点，保证前面的局部偏移仍然有效。
    for (let i = endIndex; i >= startIndex; i -= 1) {
      const entry = index.nodes[i];
      const localStart = i === startIndex ? startPosition.local : 0;
      const localEnd = i === endIndex ? endPosition.local : (entry.node.nodeValue || "").length;
      if (localEnd > localStart) wrapSegment(entry.node, localStart, localEnd, annotation);
    }
  }

  function clearHighlights() {
    if (!state?.root) return;
    // 反向展开并保留内部子节点，避免销毁与其他高亮模块（如文内查找）嵌套的节点。
    const marks = Array.from(state.root.querySelectorAll(".annotation-highlight")).reverse();
    for (const mark of marks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize?.();
    }
  }

  function applyHighlights() {
    clearHighlights();
    if (!state?.root) return;
    const unresolved = new Set();
    // 每条批注重新建立文本索引，保证重叠批注和节点拆分后的偏移始终准确。
    for (const annotation of [...state.annotations].sort((left, right) => left.start - right.start)) {
      const index = buildTextIndex(state.root);
      const position = locateAnnotation(index, annotation);
      if (!position) {
        unresolved.add(annotation.id);
        continue;
      }
      wrapRange(index, position.start, position.end, annotation);
    }
    state.unresolved = unresolved;
  }

  // ---------- 工具条与编辑器 ----------

  function hideToolbar() {
    if (toolbar) toolbar.hidden = true;
  }

  function resetSelection() {
    hideToolbar();
    pendingAnchor = null;
  }

  // 浏览器 Range 提供 getBoundingClientRect；无此能力的测试环境退回元素矩形。
  function rangeRect(range) {
    if (typeof range.getBoundingClientRect === "function") return range.getBoundingClientRect();
    const container = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    return container?.getBoundingClientRect?.() || { top: 0, bottom: 0, left: 0, width: 0 };
  }

  function positionFloating(node, rect, preferBelow) {
    node.hidden = false;
    const width = node.offsetWidth || 0;
    const height = node.offsetHeight || 0;
    const viewportWidth = root.innerWidth || 0;
    const viewportHeight = root.innerHeight || 0;
    let left = (rect.left || 0) + (rect.width || 0) / 2 - width / 2;
    left = Math.max(POSITION_MARGIN, Math.min(left, viewportWidth - width - POSITION_MARGIN));
    let top = (rect.top || 0) - height - POSITION_MARGIN;
    if (preferBelow || top < POSITION_MARGIN) top = (rect.bottom || 0) + POSITION_MARGIN;
    if (top + height > viewportHeight - POSITION_MARGIN) top = Math.max(POSITION_MARGIN, (rect.top || 0) - height - POSITION_MARGIN);
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
  }

  function buildToolbar() {
    if (toolbar) return toolbar;
    toolbar = element("div", "annotation-toolbar");
    toolbar.hidden = true;
    toolbarButton = element("button", "annotation-toolbar__button");
    toolbarButton.type = "button";
    toolbarButton.setAttribute("aria-label", "添加批注");
    toolbarButton.title = "添加批注";
    toolbarButton.innerHTML = `${icon("sticky-note", "annotation-icon")}<span>添加批注</span>`;
    // 按下时阻止默认行为，避免浏览器（尤其触摸设备）在按钮上折叠正文选区。
    const keepSelection = (event) => event.preventDefault();
    toolbarButton.addEventListener("mousedown", keepSelection);
    toolbarButton.addEventListener("pointerdown", keepSelection);
    toolbarButton.addEventListener("click", () => {
      // 使用工具条自己的锚点副本，触摸点击后即使选区折叠也能继续创建批注。
      if (toolbarAnchor) openEditor({ mode: "create", anchor: toolbarAnchor, rect: toolbarAnchor.rect });
    });
    toolbar.append(toolbarButton);
    root.document.body.append(toolbar);
    return toolbar;
  }

  function showToolbar(rect, anchor) {
    if (!toolbar) buildToolbar();
    toolbarAnchor = anchor;
    positionFloating(toolbar, rect, false);
  }

  function editorErrorText(visible, message) {
    if (!editorError) return;
    editorError.hidden = !visible;
    editorError.textContent = visible ? message : "";
  }

  function updateEditorState() {
    if (!editor || !editorInput) return;
    const length = editorInput.value.length;
    if (editorCount) editorCount.textContent = `${length}/${MAX_NOTE_LENGTH}`;
    if (editorSave) editorSave.disabled = !editorInput.value.trim();
  }

  function releaseEditorDismiss() {
    if (editorOutsideHandler) {
      root.document.removeEventListener("pointerdown", editorOutsideHandler);
      editorOutsideHandler = null;
    }
    if (editorEscapeHandler) {
      root.document.removeEventListener("keydown", editorEscapeHandler);
      editorEscapeHandler = null;
    }
  }

  function dismissEditor(restoreFocus = true) {
    if (!editor || editor.hidden) return;
    editor.hidden = true;
    editorErrorText(false, "");
    releaseEditorDismiss();
    const returnTarget = editorReturnFocus;
    const targetId = editingId;
    editingId = null;
    editorReturnFocus = null;
    pendingAnchor = null;
    if (restoreFocus) {
      // 保存或删除后高亮会被重新包裹，需要按 id 查找新的节点。
      const mark = targetId ? findHighlight(targetId) : null;
      (mark || returnTarget)?.focus?.({ preventScroll: true });
    }
  }

  function findHighlight(id) {
    if (!state?.root) return null;
    return Array.from(state.root.querySelectorAll(".annotation-highlight")).find((mark) => mark.dataset.annotationId === id) || null;
  }

  function registerEditorDismiss() {
    // 从一条批注切换到另一条时先移除旧监听，避免重复绑定泄漏。
    releaseEditorDismiss();
    editorOutsideHandler = (event) => {
      if (editor.contains(event.target)) return;
      if (event.target.closest?.(".annotation-toolbar, .annotation-highlight")) return;
      dismissEditor(true);
    };
    editorEscapeHandler = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      dismissEditor(true);
    };
    root.document.addEventListener("pointerdown", editorOutsideHandler);
    root.document.addEventListener("keydown", editorEscapeHandler);
  }

  function openEditor({ mode, annotation, anchor, rect }) {
    buildEditor();
    toolbarAnchor = null;
    editingId = mode === "edit" ? annotation.id : null;
    editorReturnFocus = mode === "edit" ? findHighlight(annotation.id) : null;
    editor.setAttribute("aria-label", mode === "edit" ? "编辑批注" : "添加批注");
    editor.dataset.mode = mode;
    editorQuote.textContent = mode === "edit" ? annotation.quote : (anchor?.quote || "");
    editorInput.value = mode === "edit" ? annotation.note : "";
    editorDelete.hidden = mode !== "edit";
    editorErrorText(false, "");
    updateEditorState();
    if (mode === "create") pendingAnchor = anchor;
    positionFloating(editor, rect || { top: 0, bottom: 0, left: 0, width: 0 }, true);
    hideToolbar();
    // 编辑器已经展示引文，清除浏览器蓝色选区避免与编辑器并存。
    root.document.getSelection?.()?.removeAllRanges?.();
    editorInput.focus({ preventScroll: true });
    registerEditorDismiss();
  }

  function handleSave() {
    const note = editorInput.value.trim();
    if (!note) {
      updateEditorState();
      return;
    }
    let focusId = editingId;
    if (editingId) {
      const updated = updateAnnotation(editingId, note);
      if (!updated) {
        editorErrorText(true, "批注不存在，无法保存。");
        return;
      }
    } else if (pendingAnchor) {
      const created = addAnnotation({ ...pendingAnchor, note });
      if (!created) {
        editorErrorText(true, `每篇文档最多保存 ${MAX_ANNOTATIONS_PER_DOCUMENT} 条批注。`);
        return;
      }
      focusId = created.id;
    }
    dismissEditor(false);
    // 保存后高亮已重新包裹，按 id 聚焦新的高亮节点。
    if (focusId) findHighlight(focusId)?.focus?.({ preventScroll: true });
  }

  function handleDelete() {
    if (!editingId) return;
    if (!removeAnnotation(editingId)) return;
    dismissEditor(false);
    refreshActions();
    renderPanel();
    root.document.querySelector('[data-action="open-annotations"]')?.focus?.({ preventScroll: true });
  }

  function buildEditor() {
    if (editor) return editor;
    editor = element("div", "annotation-editor");
    editor.setAttribute("role", "dialog");
    editor.setAttribute("aria-label", "添加批注");
    editor.hidden = true;
    editorQuote = element("blockquote", "annotation-editor__quote");
    editorInput = element("textarea", "annotation-editor__input");
    editorInput.maxLength = MAX_NOTE_LENGTH;
    editorInput.placeholder = "写下你的批注…";
    editorInput.setAttribute("aria-label", "批注内容");
    editorInput.addEventListener("input", updateEditorState);
    editorInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (!editorSave.disabled) handleSave();
      }
    });
    editorError = element("p", "annotation-editor__error");
    editorError.hidden = true;
    editorError.setAttribute("role", "alert");
    editorCount = element("span", "annotation-editor__count");
    editorDelete = element("button", "annotation-editor__delete");
    editorDelete.type = "button";
    editorDelete.textContent = "删除";
    editorDelete.setAttribute("aria-label", "删除批注");
    editorDelete.hidden = true;
    editorDelete.addEventListener("click", handleDelete);
    const cancel = element("button", "annotation-editor__cancel");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.setAttribute("aria-label", "取消批注");
    cancel.addEventListener("click", () => dismissEditor(true));
    editorSave = element("button", "annotation-editor__save");
    editorSave.type = "button";
    editorSave.textContent = "保存";
    editorSave.setAttribute("aria-label", "保存批注");
    editorSave.addEventListener("click", handleSave);
    const footer = element("div", "annotation-editor__footer");
    footer.append(editorCount, editorDelete, cancel, editorSave);
    editor.append(editorQuote, editorInput, editorError, footer);
    root.document.body.append(editor);
    return editor;
  }

  // ---------- 批注面板 ----------

  function releasePanelDismiss() {
    if (panelOutsideHandler) {
      root.document.removeEventListener("click", panelOutsideHandler);
      panelOutsideHandler = null;
    }
    if (panelEscapeHandler) {
      root.document.removeEventListener("keydown", panelEscapeHandler);
      panelEscapeHandler = null;
    }
  }

  function closePanel(restoreFocus = true) {
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    releasePanelDismiss();
    if (restoreFocus) panelTrigger?.focus?.({ preventScroll: true });
    panelTrigger = null;
  }

  function annotationStatus(annotation) {
    if (!state || state.path !== annotation.path) return { missing: false, text: "" };
    const missing = state.unresolved.has(annotation.id);
    return { missing, text: missing ? "原文已变更" : "" };
  }

  function buildPanelItem(annotation) {
    const item = element("div", "annotation-item");
    item.dataset.annotationId = annotation.id;
    const status = annotationStatus(annotation);
    const main = element("button", "annotation-item__main");
    main.type = "button";
    main.setAttribute("aria-label", `查看批注：${summarize(annotation.quote)}`);
    const quote = element("span", "annotation-item__quote");
    quote.textContent = annotation.quote;
    const note = element("span", "annotation-item__note");
    note.textContent = annotation.note;
    const meta = element("span", "annotation-item__meta");
    const dateText = element("span", "annotation-item__date");
    dateText.textContent = formatDate(annotation.updatedAt || annotation.createdAt);
    const statusText = element("span", status.missing ? "annotation-item__status is-missing" : "annotation-item__status");
    statusText.textContent = status.text;
    meta.append(dateText, statusText);
    main.append(quote, note, meta);
    main.addEventListener("click", () => {
      // 原文失效时以条目本身作为编辑器定位基准。
      const rect = findHighlight(annotation.id)?.getBoundingClientRect() || main.getBoundingClientRect();
      closePanel(false);
      focusAnnotation(annotation.id);
      openEditor({ mode: "edit", annotation, rect });
    });
    const remove = element("button", "annotation-item__delete");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `删除批注：${summarize(annotation.quote)}`);
    remove.addEventListener("click", () => {
      removeAnnotation(annotation.id);
      refreshActions();
      renderPanel();
    });
    item.append(main, remove);
    return item;
  }

  function renderPanel() {
    // 面板隐藏时也保持列表与存储同步，删除后再次打开不会看到旧条目。
    if (!panel) return;
    const annotations = listAnnotations(panelPath);
    const sorted = [...annotations].sort((left, right) => left.start - right.start);
    panelList.replaceChildren();
    panelCount.textContent = String(sorted.length);
    panelNotice.hidden = !persistenceFailed;
    if (!sorted.length) {
      const empty = element("p", "annotation-panel__empty");
      empty.textContent = "选中正文文字即可添加批注，批注只保存在当前浏览器。";
      panelList.append(empty);
      return;
    }
    for (const annotation of sorted) panelList.append(buildPanelItem(annotation));
  }

  function buildPanel() {
    if (panel) return panel;
    panel = element("div", "annotation-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "文档批注");
    panel.hidden = true;
    const header = element("div", "annotation-panel__header");
    const title = element("strong", "annotation-panel__title");
    title.textContent = "文档批注";
    panelCount = element("span", "annotation-panel__count");
    const close = element("button", "annotation-panel__close");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭文档批注");
    close.addEventListener("click", () => closePanel(true));
    header.append(title, panelCount, close);
    panelNotice = element("p", "annotation-panel__notice");
    panelNotice.hidden = true;
    panelNotice.textContent = "浏览器存储不可用，批注仅在当前页面有效。";
    panelList = element("div", "annotation-panel__list");
    panel.append(header, panelNotice, panelList);
    root.document.body.append(panel);
    return panel;
  }

  function openPanel(trigger, pathName) {
    buildPanel();
    panelPath = pathName || state?.path || "";
    panelTrigger = trigger || null;
    panel.hidden = false;
    renderPanel();
    releasePanelDismiss();
    panelOutsideHandler = (event) => {
      if (panel.contains(event.target) || panelTrigger?.contains?.(event.target)) return;
      closePanel(true);
    };
    panelEscapeHandler = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closePanel(true);
    };
    root.document.addEventListener("click", panelOutsideHandler);
    root.document.addEventListener("keydown", panelEscapeHandler);
    panel.querySelector(".annotation-panel__close")?.focus?.({ preventScroll: true });
  }

  function focusAnnotation(id) {
    const mark = findHighlight(id);
    if (!mark) return;
    mark.scrollIntoView?.({ block: "center", behavior: "smooth" });
    mark.classList.add("is-current");
    if (flashTimer) root.clearTimeout(flashTimer);
    flashTimer = root.setTimeout(() => {
      mark.classList.remove("is-current");
      flashTimer = null;
    }, FLASH_DURATION);
  }

  // ---------- 页面集成 ----------

  function paintActionButton(button, count) {
    const label = count ? `文档批注（${count} 条）` : "文档批注";
    button.dataset.annotationCount = String(count);
    button.setAttribute("aria-label", label);
    button.title = label;
    button.innerHTML = `${icon("sticky-note", "page-action__icon")}${count ? `<span class="annotation-count">${count}</span>` : ""}`;
  }

  function renderActions(container, pathName) {
    if (!container) return;
    const count = pathName ? listAnnotations(pathName).length : 0;
    const button = element("button", "page-action");
    button.type = "button";
    button.dataset.action = "open-annotations";
    button.dataset.annotationPath = pathName || "";
    paintActionButton(button, count);
    button.addEventListener("click", () => openPanel(button, pathName));
    container.append(button);
  }

  function refreshActions() {
    if (!state) return;
    for (const button of root.document.querySelectorAll('[data-action="open-annotations"]')) {
      if (button.dataset.annotationPath !== state.path) continue;
      paintActionButton(button, state.annotations.length);
    }
  }

  function onSelectionChange() {
    if (!state?.root) return;
    // 编辑器打开期间焦点会离开正文，保留新建批注所需的锚点。
    if ((editor && !editor.hidden) || (panel && !panel.hidden)) {
      hideToolbar();
      return;
    }
    const selection = root.document.getSelection?.();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      resetSelection();
      return;
    }
    const range = selection.getRangeAt(0);
    const anchor = createAnchorFromRange(range);
    if (!anchor) {
      resetSelection();
      return;
    }
    const rect = rangeRect(range);
    pendingAnchor = { ...anchor, rect: { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width } };
    showToolbar(rect, pendingAnchor);
  }

  function onDocumentClick(event) {
    const mark = event.target.closest?.(".annotation-highlight");
    if (!mark || !state) return;
    const annotation = state.annotations.find((item) => item.id === mark.dataset.annotationId);
    if (!annotation) return;
    event.preventDefault();
    openEditor({ mode: "edit", annotation, rect: mark.getBoundingClientRect() });
  }

  function onDocumentKeyDown(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const mark = event.target.closest?.(".annotation-highlight");
    if (!mark || !state) return;
    const annotation = state.annotations.find((item) => item.id === mark.dataset.annotationId);
    if (!annotation) return;
    event.preventDefault();
    openEditor({ mode: "edit", annotation, rect: mark.getBoundingClientRect() });
  }

  function enhance(article, pathName) {
    teardown();
    if (!article || typeof pathName !== "string") return 0;
    const body = article.querySelector(".markdown-body") || article;
    state = { path: pathName, root: body, annotations: listAnnotations(pathName), unresolved: new Set() };
    buildToolbar();
    buildEditor();
    applyHighlights();
    refreshActions();
    return state.annotations.length;
  }

  function teardown() {
    hideToolbar();
    dismissEditor(false);
    closePanel(false);
    clearHighlights();
    state = null;
    pendingAnchor = null;
    toolbarAnchor = null;
    if (flashTimer) {
      root.clearTimeout(flashTimer);
      flashTimer = null;
    }
  }

  root.document.addEventListener("selectionchange", onSelectionChange);
  root.document.addEventListener("click", onDocumentClick);
  root.document.addEventListener("keydown", onDocumentKeyDown);
  root.addEventListener("scroll", hideToolbar, { passive: true, capture: true });
  root.addEventListener("resize", hideToolbar);

  return {
    enhance,
    teardown,
    renderActions,
    listAnnotations,
    listLegacyAnnotations,
    addAnnotation,
    updateAnnotation,
    removeAnnotation,
    getSiteScope,
    setSiteScope,
    MAX_ANNOTATIONS_PER_DOCUMENT,
    MAX_NOTE_LENGTH
  };
});
