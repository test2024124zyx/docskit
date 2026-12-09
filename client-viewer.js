/* 图片与图表查看器：缩放、拖动、切换、下载；视频继续使用原生控件。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitViewer = api;
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";
  let overlay = null;
  let stage = null;
  let canvas = null;
  let titleElement = null;
  let downloadElement = null;
  let counterElement = null;
  let zoomGroup = null;
  let zoomValue = null;
  let prevButton = null;
  let nextButton = null;
  let hintElement = null;
  let closeButton = null;
  let state = null;
  let trigger = null;
  let keyHandler = null;
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  let dragging = false;
  let dragStart = null;

  function icon(name) {
    return root.iconSvg ? root.iconSvg(name, "code-viewer-icon") : "";
  }

  function buildOverlay() {
    if (overlay) return overlay;
    const element = (tag) => root.document.createElement(tag);
    overlay = element("div");
    overlay.className = "media-lightbox";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "内容预览");
    overlay.hidden = true;

    const backdrop = element("div");
    backdrop.className = "media-lightbox__backdrop";
    backdrop.addEventListener("click", close);

    const panel = element("div");
    panel.className = "media-lightbox__panel";
    const toolbar = element("div");
    toolbar.className = "media-lightbox__toolbar";
    titleElement = element("span");
    titleElement.className = "media-lightbox__title";
    counterElement = element("span");
    counterElement.className = "media-lightbox__counter";
    counterElement.hidden = true;
    zoomGroup = element("div");
    zoomGroup.className = "media-lightbox__zoom";
    const zoomOut = element("button");
    zoomOut.type = "button";
    zoomOut.className = "media-lightbox__zoom-button";
    zoomOut.setAttribute("aria-label", "缩小");
    zoomOut.textContent = "−";
    zoomOut.addEventListener("click", () => setZoom(scale - 0.25));
    zoomValue = element("span");
    zoomValue.className = "media-lightbox__zoom-value";
    zoomValue.textContent = "100%";
    const zoomIn = element("button");
    zoomIn.type = "button";
    zoomIn.className = "media-lightbox__zoom-button";
    zoomIn.setAttribute("aria-label", "放大");
    zoomIn.textContent = "+";
    zoomIn.addEventListener("click", () => setZoom(scale + 0.25));
    const zoomReset = element("button");
    zoomReset.type = "button";
    zoomReset.className = "media-lightbox__zoom-button";
    zoomReset.setAttribute("aria-label", "重置缩放");
    zoomReset.textContent = "1:1";
    zoomReset.addEventListener("click", resetZoom);
    zoomGroup.append(zoomOut, zoomValue, zoomIn, zoomReset);
    downloadElement = element("a");
    downloadElement.className = "media-lightbox__download";
    downloadElement.textContent = "下载";
    downloadElement.hidden = true;
    closeButton = element("button");
    closeButton.type = "button";
    closeButton.className = "media-lightbox__close";
    closeButton.setAttribute("aria-label", "关闭预览");
    closeButton.textContent = "×";
    closeButton.addEventListener("click", close);
    toolbar.append(titleElement, counterElement, zoomGroup, downloadElement, closeButton);

    stage = element("div");
    stage.className = "media-lightbox__stage";
    canvas = element("div");
    canvas.className = "media-lightbox__canvas";
    stage.append(canvas);
    prevButton = element("button");
    prevButton.type = "button";
    prevButton.className = "media-lightbox__nav media-lightbox__nav--prev";
    prevButton.setAttribute("aria-label", "上一个");
    prevButton.textContent = "‹";
    prevButton.addEventListener("click", () => step(-1));
    nextButton = element("button");
    nextButton.type = "button";
    nextButton.className = "media-lightbox__nav media-lightbox__nav--next";
    nextButton.setAttribute("aria-label", "下一个");
    nextButton.textContent = "›";
    nextButton.addEventListener("click", () => step(1));
    hintElement = element("div");
    hintElement.className = "media-lightbox__hint";
    hintElement.textContent = "Esc 关闭 · ← → 切换 · + / − 缩放 · 双击放大";
    panel.append(toolbar, stage, prevButton, nextButton, hintElement);
    overlay.append(backdrop, panel);
    root.document.body.append(overlay);

    stage.addEventListener("wheel", (event) => {
      if (!isZoomable()) return;
      event.preventDefault();
      setZoom(scale + (event.deltaY < 0 ? 0.25 : -0.25));
    }, { passive: false });
    stage.addEventListener("dblclick", () => {
      if (isZoomable()) setZoom(scale > 1 ? 1 : 2);
    });
    stage.addEventListener("pointerdown", (event) => {
      if (!isZoomable() || scale <= 1) return;
      dragging = true;
      dragStart = { x: event.clientX - offsetX, y: event.clientY - offsetY };
      canvas.classList.add("is-dragging");
      stage.setPointerCapture?.(event.pointerId);
    });
    stage.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      offsetX = event.clientX - dragStart.x;
      offsetY = event.clientY - dragStart.y;
      applyTransform();
    });
    const endDrag = () => {
      dragging = false;
      dragStart = null;
      canvas.classList.remove("is-dragging");
    };
    stage.addEventListener("pointerup", endDrag);
    stage.addEventListener("pointercancel", endDrag);
    return overlay;
  }

  function isZoomable() {
    return state?.type === "image" || state?.type === "mermaid";
  }

  function applyTransform() {
    if (!canvas) return;
    canvas.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`;
    if (zoomValue) zoomValue.textContent = `${Math.round(scale * 100)}%`;
    stage.classList.toggle("is-zoomed", scale > 1);
  }

  function resetZoom() {
    scale = 1;
    offsetX = 0;
    offsetY = 0;
    applyTransform();
  }

  function setZoom(value) {
    const next = Math.min(4, Math.max(1, Math.round(value * 100) / 100));
    scale = next;
    if (next <= 1) { offsetX = 0; offsetY = 0; }
    applyTransform();
  }

  function downloadName(value, fallback) {
    try {
      const name = decodeURIComponent(new URL(value, root.location.href).pathname.split("/").pop() || "");
      return name || fallback;
    } catch { return fallback; }
  }

  function render() {
    canvas.replaceChildren();
    canvas.className = "media-lightbox__canvas";
    stage.className = "media-lightbox__stage";
    resetZoom();
    titleElement.textContent = state?.title || "";
    downloadElement.hidden = true;
    downloadElement.removeAttribute("href");
    downloadElement.removeAttribute("download");
    counterElement.hidden = true;
    zoomGroup.hidden = true;
    prevButton.hidden = true;
    nextButton.hidden = true;
    hintElement.hidden = true;

    if (state?.type === "image" && state.images?.length) {
      const image = root.document.createElement("img");
      image.src = state.images[state.index].currentSrc || state.images[state.index].src;
      image.alt = state.images[state.index].alt || "";
      image.draggable = false;
      canvas.append(image);
      titleElement.textContent = image.alt || "图片预览";
      downloadElement.href = image.src;
      downloadElement.download = downloadName(image.src, "image");
      downloadElement.hidden = false;
      zoomGroup.hidden = false;
      hintElement.hidden = false;
      const multiple = state.images.length > 1;
      counterElement.hidden = !multiple;
      counterElement.textContent = multiple ? `${state.index + 1} / ${state.images.length}` : "";
      prevButton.hidden = !multiple;
      nextButton.hidden = !multiple;
    } else if (state?.type === "mermaid" && state.svg) {
      const clone = state.svg.cloneNode(true);
      clone.removeAttribute("width");
      clone.removeAttribute("height");
      canvas.append(clone);
      const source = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(state.svg)}`;
      const blob = new Blob([source], { type: "image/svg+xml;charset=utf-8" });
      downloadElement.href = URL.createObjectURL(blob);
      downloadElement.download = "diagram.svg";
      downloadElement.hidden = false;
      state.objectUrl = downloadElement.href;
      zoomGroup.hidden = false;
      hintElement.hidden = false;
    } else if (state?.type === "code" && state.node) {
      stage.classList.add("media-lightbox__stage--code");
      canvas.classList.add("media-lightbox__canvas--code");
      canvas.append(state.node.cloneNode(true));
    }
  }

  function step(delta) {
    if (state?.type !== "image" || !state.images || state.images.length < 2) return;
    state.index = (state.index + delta + state.images.length) % state.images.length;
    render();
  }

  function open(options) {
    buildOverlay();
    if (state?.objectUrl) { try { URL.revokeObjectURL(state.objectUrl); } catch { /* 忽略 */ } }
    state = options;
    trigger = options.trigger || root.document.activeElement;
    render();
    overlay.hidden = false;
    closeButton.focus({ preventScroll: true });
    keyHandler = (event) => {
      if (event.key === "Escape") close();
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === "ArrowRight") step(1);
      else if (event.key === "+" || event.key === "=") { event.preventDefault(); if (isZoomable()) setZoom(scale + 0.25); }
      else if (event.key === "-") { event.preventDefault(); if (isZoomable()) setZoom(scale - 0.25); }
      else if (event.key === "0") { if (isZoomable()) resetZoom(); }
    };
    root.document.addEventListener("keydown", keyHandler);
  }

  function close() {
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    if (state?.objectUrl) { try { URL.revokeObjectURL(state.objectUrl); } catch { /* 忽略 */ } }
    state = null;
    if (keyHandler) { root.document.removeEventListener("keydown", keyHandler); keyHandler = null; }
    trigger?.focus?.({ preventScroll: true });
    trigger = null;
  }

  function openImages(image) {
    const images = Array.from(root.document.querySelectorAll(".markdown-body img")).filter((item) => item.currentSrc || item.src);
    const index = images.indexOf(image);
    open({ type: "image", images, index: index >= 0 ? index : 0, title: image.alt || "图片预览", trigger: image });
  }

  function openMermaid(svg, triggerElement) {
    open({ type: "mermaid", svg, title: "图表预览", trigger: triggerElement || svg });
  }

  function openCode(block, triggerElement) {
    const source = block.querySelector(".markdown-code__pre") || block;
    const label = block.querySelector(".code-header span")?.textContent || "代码预览";
    open({ type: "code", node: source, title: label, trigger: triggerElement || block });
  }

  function enhance(article) {
    if (!article) return;
    for (const image of article.querySelectorAll(".markdown-body img")) image.classList.add("is-zoomable");
    for (const block of article.querySelectorAll(".markdown-body .code-block")) {
      const header = block.querySelector(".code-header");
      if (!header || header.querySelector(".code-viewer-actions")) continue;
      const actions = root.document.createElement("div");
      actions.className = "code-viewer-actions";
      const full = root.document.createElement("button");
      full.type = "button";
      full.className = "code-viewer-button";
      full.dataset.action = "code-fullscreen";
      full.setAttribute("aria-label", "全屏查看代码");
      full.title = "全屏查看代码";
      full.innerHTML = icon("maximize");
      full.addEventListener("click", () => openCode(block, full));
      const collapse = root.document.createElement("button");
      collapse.type = "button";
      collapse.className = "code-viewer-button";
      collapse.dataset.action = "code-collapse";
      collapse.setAttribute("aria-label", "折叠代码");
      collapse.title = "折叠代码";
      collapse.setAttribute("aria-expanded", "true");
      collapse.innerHTML = icon("chevron-down");
      collapse.addEventListener("click", () => {
        const collapsed = block.classList.toggle("is-collapsed");
        collapse.setAttribute("aria-expanded", String(!collapsed));
        const label = collapsed ? "展开代码" : "折叠代码";
        collapse.title = label;
        collapse.setAttribute("aria-label", label);
      });
      actions.append(full, collapse);
      header.append(actions);
    }
  }

  root.document.addEventListener("click", (event) => {
    const image = event.target.closest?.(".markdown-body img");
    if (image) {
      event.preventDefault();
      openImages(image);
      return;
    }
    const diagram = event.target.closest?.(".markdown-diagram");
    if (diagram) {
      const svg = diagram.querySelector("svg");
      if (svg) {
        event.preventDefault();
        openMermaid(svg, event.target);
      }
    }
  });

  return { enhance, close };
});
