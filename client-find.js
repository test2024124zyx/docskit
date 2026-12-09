/* 当前文档内查找：高亮匹配文本、上一个/下一个跳转，不改变原文数据。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitFind = api;
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";
  const MARK_CLASS = "find-highlight";
  let bar = null;
  let input = null;
  let counter = null;
  let marks = [];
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
    for (const mark of marks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parent.replaceChild(root.document.createTextNode(mark.textContent || ""), mark);
      parent.normalize?.();
    }
    marks = [];
    current = -1;
    update();
  }

  function update() {
    if (counter) counter.textContent = marks.length ? `${current + 1}/${marks.length}` : "0/0";
    marks.forEach((mark, index) => mark.classList.toggle("is-current", index === current));
  }

  function scrollToCurrent() {
    const mark = marks[current];
    if (!mark) return;
    mark.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }

  function step(delta) {
    if (!marks.length) return;
    current = (current + delta + marks.length) % marks.length;
    update();
    scrollToCurrent();
  }

  function run(value) {
    clearMarks();
    const needle = String(value || "").trim().toLocaleLowerCase();
    const area = root.document.querySelector(".markdown-body");
    if (!needle || !area) return;
    const filter = root.NodeFilter?.SHOW_TEXT;
    if (!filter) return;
    const walker = root.document.createTreeWalker(area, filter);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.nodeValue?.trim()) continue;
      if (node.parentElement?.closest("script, style, textarea, input")) continue;
      nodes.push(node);
    }
    for (const node of nodes) {
      const text = node.nodeValue;
      const lower = text.toLocaleLowerCase();
      let cursor = 0;
      let index = lower.indexOf(needle);
      if (index < 0) continue;
      const fragment = root.document.createDocumentFragment();
      while (index >= 0) {
        fragment.append(text.slice(cursor, index));
        const mark = root.document.createElement("mark");
        mark.className = MARK_CLASS;
        mark.textContent = text.slice(index, index + needle.length);
        fragment.append(mark);
        marks.push(mark);
        cursor = index + needle.length;
        index = lower.indexOf(needle, cursor);
      }
      fragment.append(text.slice(cursor));
      node.replaceWith(fragment);
    }
    current = marks.length ? 0 : -1;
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
