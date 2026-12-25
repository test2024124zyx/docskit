/* 沉浸式图片与图表查看器：深色全屏、顶部图标工具条、缩放、旋转、拖动、切换与下载；视频使用原生控件。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitViewer = api;
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";

  // 旋转以直角为步长，非直角方向需要交换宽高约束，避免旋转后超出视口。
  const ROTATION_STEP = 90;
  const HALF_ROTATION = ROTATION_STEP * 2;
  const FULL_ROTATION = ROTATION_STEP * 4;
  // 缩放范围、按钮步长、双击倍率和百分比换算，供各输入方式共享，避免散落魔数。
  const ZOOM_MIN = 1;
  const ZOOM_MAX = 4;
  const ZOOM_STEP = 0.25;
  const ZOOM_DOUBLE = 2;
  const PERCENT = 100;
  // 打开查看器时锁定页面滚动，关闭时解除。
  const BODY_LOCK_CLASS = "is-lightbox-open";
  // 图表按视口适配时的默认留白，与 css/reader.css 中的查看器变量保持一致。
  const DEFAULT_VIEWER_EDGE_X = 48;
  const DEFAULT_VIEWER_EDGE_Y = 24;
  const DEFAULT_VIEWER_TOOLBAR_HEIGHT = 64;
  const DEFAULT_VIEWPORT_WIDTH = 1280;
  const DEFAULT_VIEWPORT_HEIGHT = 800;
  // 矢量图表可以无损放大，初始适配最多放大 6 倍，避免超大图把缩放按钮推到极端。
  const MAX_INITIAL_CHART_SCALE = 6;

  let overlay = null;
  let stage = null;
  let canvas = null;
  let toolbar = null;
  let counterElement = null;
  let zoomGroup = null;
  let zoomValue = null;
  let rotateGroup = null;
  let downloadElement = null;
  let prevButton = null;
  let nextButton = null;
  let closeButton = null;
  let state = null;
  let trigger = null;
  let keyHandler = null;
  let scale = 1;
  let rotation = 0;
  let offsetX = 0;
  let offsetY = 0;
  let dragging = false;
  let dragStart = null;

  function icon(name, className) {
    return root.iconSvg ? root.iconSvg(name, className || "media-lightbox__icon") : "";
  }

  // 顶部工具条统一使用图标按钮 + 无障碍标签，不在沉浸式背景上堆放文字和白色容器。
  function createControl(label, iconName, onClick, className) {
    const button = root.document.createElement("button");
    button.type = "button";
    button.className = className ? `media-lightbox__control ${className}` : "media-lightbox__control";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.innerHTML = icon(iconName);
    button.addEventListener("click", onClick);
    return button;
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

    // 舞台铺满视口，图片直接悬浮在深色背景上，不再有白色面板。
    stage = element("div");
    stage.className = "media-lightbox__stage";
    canvas = element("div");
    canvas.className = "media-lightbox__canvas";
    stage.append(canvas);

    prevButton = createControl("上一个", "chevron-left", () => step(-1), "media-lightbox__nav media-lightbox__nav--prev");
    prevButton.hidden = true;
    nextButton = createControl("下一个", "chevron-right", () => step(1), "media-lightbox__nav media-lightbox__nav--next");
    nextButton.hidden = true;

    toolbar = element("div");
    toolbar.className = "media-lightbox__toolbar";
    counterElement = element("span");
    counterElement.className = "media-lightbox__counter";
    counterElement.hidden = true;

    zoomGroup = element("div");
    zoomGroup.className = "media-lightbox__zoom";
    zoomGroup.hidden = true;
    const zoomOut = createControl("缩小", "zoom-out", () => setZoom(scale - ZOOM_STEP));
    zoomValue = element("span");
    zoomValue.className = "media-lightbox__zoom-value";
    zoomValue.textContent = "100%";
    const zoomIn = createControl("放大", "zoom-in", () => setZoom(scale + ZOOM_STEP));
    const zoomReset = createControl("重置视图", "fit-screen", resetView);
    zoomGroup.append(zoomOut, zoomValue, zoomIn, zoomReset);

    // 正反方向各一个旋转入口，每次旋转 90°，便于校正横竖拍照片和宽图表。
    rotateGroup = element("div");
    rotateGroup.className = "media-lightbox__rotate";
    rotateGroup.hidden = true;
    const rotateLeft = createControl("逆时针旋转", "rotate-ccw", () => rotate(-ROTATION_STEP));
    const rotateRight = createControl("顺时针旋转", "rotate-cw", () => rotate(ROTATION_STEP));
    rotateGroup.append(rotateLeft, rotateRight);

    downloadElement = element("a");
    downloadElement.className = "media-lightbox__control media-lightbox__download";
    downloadElement.hidden = true;
    downloadElement.title = "下载原图";
    downloadElement.setAttribute("aria-label", "下载原图");
    downloadElement.innerHTML = icon("download");

    closeButton = createControl("关闭预览", "x", close, "media-lightbox__close");

    toolbar.append(counterElement, zoomGroup, rotateGroup, downloadElement, closeButton);
    overlay.append(stage, prevButton, nextButton, toolbar);
    root.document.body.append(overlay);

    overlay.addEventListener("click", (event) => {
      // 点击图片、工具条或切换按钮属于操作，其余空白区域用于关闭。
      if (event.target.closest?.(".media-lightbox__canvas, .media-lightbox__toolbar, .media-lightbox__nav")) return;
      close();
    });
    overlay.addEventListener("wheel", (event) => {
      if (!isZoomable() || !event.target.closest?.(".media-lightbox__canvas")) return;
      event.preventDefault();
      setZoom(scale + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
    }, { passive: false });
    overlay.addEventListener("dblclick", (event) => {
      if (!isZoomable() || !event.target.closest?.(".media-lightbox__canvas")) return;
      setZoom(scale > ZOOM_MIN ? ZOOM_MIN : ZOOM_DOUBLE);
    });
    overlay.addEventListener("pointerdown", (event) => {
      if (!isZoomable() || scale <= ZOOM_MIN || !event.target.closest?.(".media-lightbox__canvas")) return;
      dragging = true;
      dragStart = { x: event.clientX - offsetX, y: event.clientY - offsetY };
      canvas.classList.add("is-dragging");
      overlay.setPointerCapture?.(event.pointerId);
    });
    overlay.addEventListener("pointermove", (event) => {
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
    overlay.addEventListener("pointerup", endDrag);
    overlay.addEventListener("pointercancel", endDrag);
    return overlay;
  }

  function isZoomable() {
    return state?.type === "image" || state?.type === "mermaid";
  }

  function applyTransform() {
    if (!canvas) return;
    canvas.style.transform = `translate(${offsetX}px, ${offsetY}px) rotate(${rotation}deg) scale(${scale})`;
    // 直角旋转时图片的布局宽高互换，通过类名切换 CSS 中的最大宽高约束。
    canvas.classList.toggle("is-quarter-turn", rotation % HALF_ROTATION !== 0);
    if (zoomValue) zoomValue.textContent = `${Math.round(scale * PERCENT)}%`;
    stage.classList.toggle("is-zoomed", scale > ZOOM_MIN);
  }

  function resetView() {
    scale = ZOOM_MIN;
    rotation = 0;
    offsetX = 0;
    offsetY = 0;
    applyTransform();
  }

  function setZoom(value) {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * PERCENT) / PERCENT));
    scale = next;
    if (next <= ZOOM_MIN) {
      offsetX = 0;
      offsetY = 0;
    }
    applyTransform();
  }

  function rotate(delta) {
    if (!isZoomable()) return;
    rotation = (rotation + delta + FULL_ROTATION) % FULL_ROTATION;
    applyTransform();
  }

  function parseViewBox(value) {
    const parts = String(value || "").trim().split(/[\s,]+/).map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) return null;
    return parts[2] > 0 && parts[3] > 0 ? { width: parts[2], height: parts[3] } : null;
  }

  function viewerMetric(name, fallback) {
    try {
      const value = parseFloat(root.getComputedStyle(overlay).getPropertyValue(name));
      return Number.isFinite(value) ? value : fallback;
    } catch { return fallback; }
  }

  function chartDisplaySize(viewBox) {
    const edgeX = viewerMetric("--viewer-edge-x", DEFAULT_VIEWER_EDGE_X);
    const edgeY = viewerMetric("--viewer-edge-y", DEFAULT_VIEWER_EDGE_Y);
    const toolbar = viewerMetric("--viewer-toolbar-height", DEFAULT_VIEWER_TOOLBAR_HEIGHT);
    const availableWidth = Math.max(viewBox.width, (root.innerWidth || DEFAULT_VIEWPORT_WIDTH) - edgeX * 2);
    const availableHeight = Math.max(viewBox.height, (root.innerHeight || DEFAULT_VIEWPORT_HEIGHT) - toolbar - edgeY * 2);
    const fit = Math.min(availableWidth / viewBox.width, availableHeight / viewBox.height, MAX_INITIAL_CHART_SCALE);
    const scale = Math.max(1, fit);
    return { width: Math.round(viewBox.width * scale), height: Math.round(viewBox.height * scale) };
  }

  function downloadName(value, fallback) {
    const raw = String(value || "").trim();
    if (!raw || /^(?:data:|blob:)/i.test(raw)) return fallback;
    try {
      const parsed = new URL(raw, root.location.href);
      // 动态站资源通过 /api/asset?path=... 或 /api/download?path=...（含子路径前缀）提供，取 path 参数的末段文件名。
      if (parsed.origin === root.location.origin && /(?:^|\/)api\/(?:asset|download)$/.test(parsed.pathname)) {
        const assetPath = parsed.searchParams.get("path") || "";
        if (assetPath) {
          const normalized = assetPath.replace(/\\/g, "/").split(/[?#]/)[0];
          const baseName = normalized.split("/").filter(Boolean).pop() || "";
          if (baseName) return baseName;
        }
      }
      const name = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() || "");
      return name || fallback;
    } catch { return fallback; }
  }

  function setDownload(label, href, fileName) {
    downloadElement.hidden = !href;
    downloadElement.setAttribute("aria-label", label);
    downloadElement.title = label;
    if (!href) {
      downloadElement.removeAttribute("href");
      downloadElement.removeAttribute("download");
      return;
    }
    downloadElement.href = href;
    downloadElement.download = fileName;
  }

  function render() {
    canvas.replaceChildren();
    canvas.className = "media-lightbox__canvas";
    stage.className = "media-lightbox__stage";
    resetView();
    overlay.setAttribute("aria-label", state?.title || "内容预览");
    setDownload("下载", "", "");
    counterElement.hidden = true;
    counterElement.textContent = "";
    zoomGroup.hidden = true;
    rotateGroup.hidden = true;
    prevButton.hidden = true;
    nextButton.hidden = true;

    if (state?.type === "image" && state.images?.length) {
      const image = root.document.createElement("img");
      image.src = state.images[state.index].currentSrc || state.images[state.index].src;
      image.alt = state.images[state.index].alt || "";
      image.draggable = false;
      canvas.append(image);
      overlay.setAttribute("aria-label", image.alt || "图片预览");
      setDownload("下载原图", image.src, downloadName(image.src, "image"));
      zoomGroup.hidden = false;
      rotateGroup.hidden = false;
      const multiple = state.images.length > 1;
      counterElement.hidden = !multiple;
      counterElement.textContent = multiple ? `${state.index + 1} / ${state.images.length}` : "";
      prevButton.hidden = !multiple;
      nextButton.hidden = !multiple;
    } else if (state?.type === "mermaid" && state.svg) {
      const clone = state.svg.cloneNode(true);
      const sourceWidth = clone.getAttribute("width");
      const sourceHeight = clone.getAttribute("height");
      clone.removeAttribute("width");
      clone.removeAttribute("height");
      // 去掉 Mermaid 内联的 max-width 上限，按 viewBox 和视口给 SVG 明确的布局尺寸。
      const viewBox = parseViewBox(clone.getAttribute("viewBox"));
      if (viewBox) {
        const display = chartDisplaySize(viewBox);
        clone.setAttribute("width", String(display.width));
        clone.setAttribute("height", String(display.height));
        clone.style.removeProperty("max-width");
        clone.style.removeProperty("max-height");
      } else {
        if (sourceWidth) clone.setAttribute("width", sourceWidth);
        if (sourceHeight) clone.setAttribute("height", sourceHeight);
      }
      canvas.append(clone);
      const source = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(state.svg)}`;
      const blob = new Blob([source], { type: "image/svg+xml;charset=utf-8" });
      state.objectUrl = URL.createObjectURL(blob);
      setDownload("下载图表", state.objectUrl, "diagram.svg");
      zoomGroup.hidden = false;
      rotateGroup.hidden = false;
    } else if (state?.type === "code" && state.node) {
      // 代码全屏复用同一舞台，但保持深色代码背景且不提供图片专属操作。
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

  // Tab 焦点限制在查看器内部，避免键盘用户把焦点移到背后的文档。
  function trapFocus(event) {
    const items = Array.from(overlay.querySelectorAll("button, a[href]"))
      .filter((element) => !element.closest("[hidden]") && !element.disabled);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = root.document.activeElement;
    if (event.shiftKey && (active === first || !overlay.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !overlay.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  function onKeyDown(event) {
    if (!overlay || overlay.hidden) return;
    if (event.key === "Escape") { close(); return; }
    if (event.key === "Tab") { trapFocus(event); return; }
    if (event.key === "ArrowLeft") { event.preventDefault(); step(-1); return; }
    if (event.key === "ArrowRight") { event.preventDefault(); step(1); return; }
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      if (isZoomable()) setZoom(scale + ZOOM_STEP);
      return;
    }
    if (event.key === "-") {
      event.preventDefault();
      if (isZoomable()) setZoom(scale - ZOOM_STEP);
      return;
    }
    if (event.key === "0" && isZoomable()) resetView();
  }

  function open(options) {
    buildOverlay();
    if (state?.objectUrl) { try { URL.revokeObjectURL(state.objectUrl); } catch { /* 忽略 */ } }
    state = options;
    trigger = options.trigger || root.document.activeElement;
    render();
    overlay.hidden = false;
    root.document.body.classList.add(BODY_LOCK_CLASS);
    closeButton.focus({ preventScroll: true });
    keyHandler = onKeyDown;
    root.document.addEventListener("keydown", keyHandler);
  }

  function close() {
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    root.document.body.classList.remove(BODY_LOCK_CLASS);
    if (state?.objectUrl) { try { URL.revokeObjectURL(state.objectUrl); } catch { /* 忽略 */ } }
    state = null;
    if (keyHandler) {
      root.document.removeEventListener("keydown", keyHandler);
      keyHandler = null;
    }
    trigger?.focus?.({ preventScroll: true });
    trigger = null;
  }

  function isLinkedImage(image) {
    return Boolean(image?.closest?.("a[href]"));
  }

  function openImages(image) {
    const images = Array.from(root.document.querySelectorAll(".markdown-body img"))
      .filter((item) => !isLinkedImage(item) && (item.currentSrc || item.src));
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
    for (const image of article.querySelectorAll(".markdown-body img")) {
      // 带链接的图片遵循作者定义的链接导航，不劫持为查看器按钮。
      if (isLinkedImage(image)) continue;
      image.classList.add("is-zoomable");
      // 普通图片提供可进入 Tab 顺序的键盘预览入口，关闭后焦点回到原图片。
      image.tabIndex = 0;
      image.setAttribute("role", "button");
      const alt = (image.getAttribute("alt") || "").trim();
      image.setAttribute("aria-label", alt ? `预览图片：${alt}` : "预览图片");
    }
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
      full.innerHTML = icon("maximize", "code-viewer-icon");
      full.addEventListener("click", () => openCode(block, full));
      const collapse = root.document.createElement("button");
      collapse.type = "button";
      collapse.className = "code-viewer-button";
      collapse.dataset.action = "code-collapse";
      collapse.setAttribute("aria-label", "折叠代码");
      collapse.title = "折叠代码";
      collapse.setAttribute("aria-expanded", "true");
      collapse.innerHTML = icon("chevron-down", "code-viewer-icon");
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
      if (isLinkedImage(image)) return;
      event.preventDefault();
      openImages(image);
      return;
    }
    const diagram = event.target.closest?.(".markdown-diagram");
    // 代码块头部包含查看器和复制图标，点击这些控件时不能误开图表预览。
    if (diagram && !event.target.closest?.(".code-header")) {
      // 必须取图表源的 SVG；头部操作按钮里也有 SVG 图标。
      const svg = diagram.querySelector(".markdown-mermaid__source svg");
      if (svg) {
        event.preventDefault();
        openMermaid(svg, event.target);
      }
    }
  });

  root.document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const image = event.target?.matches?.(".markdown-body img.is-zoomable") ? event.target : null;
    if (!image || isLinkedImage(image)) return;
    event.preventDefault();
    openImages(image);
  });

  return { enhance, close };
});
