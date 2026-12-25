/* 当前文档内查找：高亮匹配文本、上一个/下一个跳转，不改变原文数据。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitFind = api;
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";
  const MARK_CLASS = "find-highlight";
  const BLOCK_SELECTOR = "p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, pre, dd, dt, figcaption, summary, caption, address, article, section, aside, header, footer, div";
  let bar = null;
  let input = null;
  let counter = null;
  // 每处逻辑命中可能跨多个行内文本节点，因此按命中分组存储对应的 mark 片段。
  let matches = [];
  let current = -1;
  let trigger = null;
  let escapeHandler = null;

  function buildBar() {
    if (bar) return bar;
    const element = (tag) => root.document.createElement(tag);
    bar = element("div");
    bar.className = "find-bar";
    bar.setAttribute("role", "search");
    bar.hidden = true;
    input = element("input");
    input.type = "search";
    input.placeholder = "在本文中查找…";
    input.setAttribute("aria-label", "在本文中查找");
    input.addEventListener("input", () => run(input.value));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      }
    });
    counter = element("span");
    counter.className = "find-bar__count";
    counter.textContent = "0/0";
    const prev = element("button");
    prev.type = "button";
    prev.setAttribute("aria-label", "上一个匹配");
    prev.textContent = "↑";
    prev.addEventListener("click", () => step(-1));
    const next = element("button");
    next.type = "button";
    next.setAttribute("aria-label", "下一个匹配");
    next.textContent = "↓";
    next.addEventListener("click", () => step(1));
    const close = element("button");
    close.type = "button";
    close.setAttribute("aria-label", "关闭查找");
    close.textContent = "×";
    close.addEventListener("click", closeBar);
    bar.append(input, counter, prev, next, close);
    root.document.body.append(bar);
    return bar;
  }

  function clearMarks() {
    // 反向展开查找标记并保留其内部子节点，避免清除内部新建的批注高亮或行内结构。
    const toUnwrap = [];
    for (const group of matches) {
      for (const mark of group) toUnwrap.push(mark);
    }
    for (const mark of toUnwrap.reverse()) {
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize?.();
    }
    matches = [];
    current = -1;
    update();
  }

  function update() {
    if (counter) counter.textContent = matches.length ? `${current + 1}/${matches.length}` : "0/0";
    matches.forEach((group, index) => {
      const active = index === current;
      for (const mark of group) mark.classList.toggle("is-current", active);
    });
  }

  function scrollToCurrent() {
    const firstMark = matches[current]?.[0];
    if (!firstMark) return;
    firstMark.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }

  function step(delta) {
    if (!matches.length) return;
    current = (current + delta + matches.length) % matches.length;
    update();
    scrollToCurrent();
  }

  function logicalBlockOf(textNode, area) {
    let element = textNode.parentElement;
    while (element && element !== area) {
      if (element.matches?.(BLOCK_SELECTOR)) return element;
      element = element.parentElement;
    }
    return area;
  }

  function hasLineBreakBetween(previousNode, nextNode, rootElement) {
    const range = root.document.createRange();
    try {
      range.setStartAfter(previousNode);
      range.setEndBefore(nextNode);
      return Boolean(range.cloneContents().querySelector?.("br"));
    } catch { return false; }
  }

  function collectLogicalBlocks(area) {
    const filter = root.NodeFilter?.SHOW_TEXT;
    if (!filter) return [];
    const walker = root.document.createTreeWalker(area, filter);
    const blocks = [];
    let currentGroup = null;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.nodeValue) continue;
      if (node.parentElement?.closest("script, style, textarea, input")) continue;
      const block = logicalBlockOf(node, area);
      // 块级容器外仅用于源码缩进的纯空白文本不参与匹配。
      if (block === area && !node.nodeValue.trim()) continue;
      const splitByBreak = currentGroup && currentGroup.block === block
        && hasLineBreakBetween(currentGroup.nodes[currentGroup.nodes.length - 1].node, node, area);
      if (!currentGroup || currentGroup.block !== block || splitByBreak) {
        currentGroup = { block, nodes: [], text: "" };
        blocks.push(currentGroup);
      }
      const start = currentGroup.text.length;
      const value = node.nodeValue;
      currentGroup.nodes.push({ node, start, end: start + value.length });
      currentGroup.text += value;
    }
    return blocks;
  }

  function wrapSlice(textNode, localStart, localEnd) {
    if (localEnd <= localStart) return null;
    const length = (textNode.nodeValue || "").length;
    let target = textNode;
    if (localStart > 0) target = target.splitText(localStart);
    if (localEnd - localStart < (target.nodeValue || "").length) {
      target.splitText(localEnd - localStart);
    }
    const mark = root.document.createElement("mark");
    mark.className = MARK_CLASS;
    target.parentNode.insertBefore(mark, target);
    mark.appendChild(target);
    return mark;
  }

  function run(value) {
    clearMarks();
    const needle = String(value || "").trim().toLocaleLowerCase();
    const area = root.document.querySelector(".markdown-body");
    if (!needle || !area) return;
    const blocks = collectLogicalBlocks(area);
    for (const group of blocks) {
      const lower = group.text.toLocaleLowerCase();
      const ranges = [];
      let cursor = 0;
      let index = lower.indexOf(needle, cursor);
      while (index >= 0) {
        ranges.push({ start: index, end: index + needle.length });
        cursor = index + needle.length;
        index = lower.indexOf(needle, cursor);
      }
      if (!ranges.length) continue;
      // 在同一块内从后往前拆分文本节点，保证前面命中的偏移依然准确。
      const blockMatches = [];
      for (let rangeIndex = ranges.length - 1; rangeIndex >= 0; rangeIndex -= 1) {
        const range = ranges[rangeIndex];
        const pieceMarks = [];
        for (let nodeIndex = group.nodes.length - 1; nodeIndex >= 0; nodeIndex -= 1) {
          const entry = group.nodes[nodeIndex];
          if (entry.end <= range.start || entry.start >= range.end) continue;
          const localStart = Math.max(0, range.start - entry.start);
          const localEnd = Math.min(entry.end - entry.start, range.end - entry.start);
          const mark = wrapSlice(entry.node, localStart, localEnd);
          if (mark) pieceMarks.unshift(mark);
        }
        if (pieceMarks.length) blockMatches.unshift(pieceMarks);
      }
      matches.push(...blockMatches);
    }
    current = matches.length ? 0 : -1;
    update();
    scrollToCurrent();
  }

  function closeBar() {
    if (!bar) return;
    bar.hidden = true;
    clearMarks();
    if (input) input.value = "";
    if (escapeHandler) { root.document.removeEventListener("keydown", escapeHandler); escapeHandler = null; }
    trigger?.focus?.({ preventScroll: true });
    trigger = null;
  }

  function open(triggerElement) {
    buildBar();
    trigger = triggerElement || root.document.activeElement;
    bar.hidden = false;
    input.value = "";
    clearMarks();
    input.focus({ preventScroll: true });
    if (!escapeHandler) {
      escapeHandler = (event) => { if (event.key === "Escape") closeBar(); };
      root.document.addEventListener("keydown", escapeHandler);
    }
  }

  function renderAction(container) {
    if (!container) return;
    const button = root.document.createElement("button");
    button.type = "button";
    button.className = "page-action";
    button.dataset.action = "open-find";
    button.setAttribute("aria-label", "在本文中查找");
    button.title = "在本文中查找（Ctrl+Shift+F）";
    button.innerHTML = root.iconSvg ? root.iconSvg("search", "page-action__icon") : '<span aria-hidden="true">⌕</span>';
    button.addEventListener("click", () => open(button));
    container.append(button);
  }

  root.document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      open();
    }
  });

  return { open, close: closeBar, renderAction };
});
