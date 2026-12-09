/* 图片、图表与视频预览，以及代码块全屏和折叠。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitViewer = api;
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";
  let overlay = null;
  let state = null;
  let trigger = null;
  let closeButton = null;
  let keyHandler = null;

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
    const title = element("span");
    title.className = "media-lightbox__title";
    const download = element("a");
    download.className = "media-lightbox__download";
    download.textContent = "下载";
    download.hidden = true;
    closeButton = element("button");
    closeButton.type = "button";
    closeButton.className = "media-lightbox__close";
    closeButton.setAttribute("aria-label", "关闭预览");
    closeButton.textContent = "×";
    closeButton.addEventListener("click", close);
    toolbar.append(title, download, closeButton);

    const content = element("div");
    content.className = "media-lightbox__content";
    const prev = element("button");
    prev.type = "button";
    prev.className = "media-lightbox__nav media-lightbox__nav--prev";
    prev.setAttribute("aria-label", "上一个");
    prev.textContent = "‹";
    prev.addEventListener("click", () => step(-1));
    const next = element("button");
    next.type = "button";
    next.className = "media-lightbox__nav media-lightbox__nav--next";
    next.setAttribute("aria-label", "下一个");
    next.textContent = "›";
    next.addEventListener("click", () => step(1));

    panel.append(toolbar, content, prev, next);
    overlay.append(backdrop, panel);
    root.document.body.append(overlay);
    return overlay;
  }

  function downloadName(value, fallback) {
    try {
      const name = decodeURIComponent(new URL(value, root.location.href).pathname.split("/").pop() || "");
      return name || fallback;
    } catch { return fallback; }
  }

  function render() {
    const content = overlay.querySelector(".media-lightbox__content");
    const title = overlay.querySelector(".media-lightbox__title");
    const download = overlay.querySelector(".media-lightbox__download");
    const prev = overlay.querySelector(".media-lightbox__nav--prev");
    const next = overlay.querySelector(".media-lightbox__nav--next");
    content.replaceChildren();
    content.className = "media-lightbox__content";
    download.hidden = true;
    download.removeAttribute("href");
    download.removeAttribute("download");
    title.textContent = state?.title || "";

    if (state?.type === "image" && state.images?.length) {
      const image = root.document.createElement("img");
      image.src = state.images[state.index].currentSrc || state.images[state.index].src;
      image.alt = state.images[state.index].alt || "";
      content.append(image);
      download.href = image.src;
      download.download = downloadName(image.src, "image");
      download.hidden = false;
      const multiple = state.images.length > 1;
      prev.hidden = !multiple;
      next.hidden = !multiple;
    } else if (state?.type === "video") {
      const video = root.document.createElement("video");
      video.src = state.src;
      video.controls = true;
      video.playsInline = true;
      content.append(video);
      download.href = state.src;
      download.download = downloadName(state.src, "video");
      download.hidden = false;
      prev.hidden = true;
      next.hidden = true;
    } else if (state?.type === "mermaid" && state.svg) {
      const clone = state.svg.cloneNode(true);
      clone.removeAttribute("width");
      clone.removeAttribute("height");
      content.append(clone);
      const source = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(state.svg)}`;
      const blob = new Blob([source], { type: "image/svg+xml;charset=utf-8" });
      download.href = URL.createObjectURL(blob);
      download.download = "diagram.svg";
      download.hidden = false;
      state.objectUrl = download.href;
      prev.hidden = true;
      next.hidden = true;
    } else if (state?.type === "code" && state.node) {
      content.classList.add("media-lightbox__content--code");
      content.append(state.node.cloneNode(true));
      prev.hidden = true;
      next.hidden = true;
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

  function openVideo(video) {
    open({ type: "video", src: video.currentSrc || video.src, title: video.getAttribute("aria-label") || "视频预览", trigger: video });
  }

  function openCode(block, triggerElement) {
    const source = block.querySelector(".markdown-code__pre") || block;
    const label = block.querySelector(".code-header span")?.textContent || "代码预览";
    open({ type: "code", node: source, title: label, trigger: triggerElement || block });
  }

  function enableImages(article) {
    for (const image of article.querySelectorAll(".markdown-body img")) image.classList.add("is-zoomable");
  }

  function enhance(article) {
    if (!article) return;
    enableImages(article);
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
    for (const figure of article.querySelectorAll("figure.markdown-media")) {
      const video = figure.querySelector("video.markdown-media__player");
      if (!video || figure.querySelector(".media-expand-button")) continue;
      const button = root.document.createElement("button");
      button.type = "button";
      button.className = "media-expand-button";
      button.setAttribute("aria-label", "全屏播放视频");
      button.title = "全屏播放视频";
      button.innerHTML = icon("maximize");
      button.addEventListener("click", () => openVideo(video));
      figure.append(button);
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
