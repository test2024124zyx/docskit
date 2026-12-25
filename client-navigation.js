(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  else root.DocsKitNavigation = factory;
})(typeof window === "undefined" ? globalThis : window, function createNavigation(context) {
  const { state, window, document, docUrl, staticBuildData, staticUrl, runtimeUrl, iconSvg, copyTextToClipboard, showToast } = context;
  const $ = (selector) => document.querySelector(selector);
  const sidebar = $("#sidebar");
  const overlay = $(".mobile-overlay");
  const mobileToc = $(".mobile-toc");
  const MOBILE_WIDTH = 680;
  const COMPACT_TOPBAR_WIDTH = 1100;
  const DEFAULT_NAV_INDENT = 12;
  const COPY_FEEDBACK_MS = 1800;
  const TOC_SCROLL_IDLE_MS = 160;
  const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
  let sidebarPreviousFocus = null;
  let tocScrollTimer;
  // 目录节点的原始数据和深度保存在 WeakMap 中，展开时才创建直接子级 DOM。
  const groupState = new WeakMap();

  function config() { return state.config?.sidebar || {}; }
  function isReadmeFile(node) {
    return node?.type === "file" && /(?:^|\/)(?:readme|index)\.md$/i.test(node.path);
  }
  function directChildGroups(container) {
    if (!container) return [];
    return Array.from(container.children).filter((element) => element.classList?.contains("side-nav__group"));
  }
  function findDirectGroup(container, groupPath) {
    return directChildGroups(container).find((group) => group.dataset.groupPath === groupPath) || null;
  }
  function applyNavDepth(element, depth) {
    const value = Number(config().indent);
    const indent = Number.isFinite(value) ? Math.max(0, value) : DEFAULT_NAV_INDENT;
    element.style.setProperty("--nav-depth", depth);
    element.style.setProperty("--nav-offset", `${depth * indent}px`);
  }
  function applyNodeIconColor(element, node) {
    if (node.iconColor) element.style.setProperty("--nav-icon-color", node.iconColor);
  }
  function refreshNavHeight(group) {
    // 沿父级链迭代刷新高度，避免深目录下递归调用造成调用栈和同步布局开销。
    let current = group;
    while (current) {
      const children = current.querySelector(":scope > .side-nav__children");
      const heading = current.querySelector(":scope > .side-nav__heading");
      if (children) {
        children.style.maxHeight = heading?.getAttribute("aria-expanded") === "true" ? `${children.scrollHeight}px` : "0px";
      }
      current = current.parentElement?.closest(".side-nav__group") || null;
    }
  }
  function setGroupExpanded(group, expanded) {
    const heading = group.querySelector(":scope > .side-nav__heading");
    const children = group.querySelector(":scope > .side-nav__children");
    if (!heading || !children) return;
    // 只有展开动作才加载直接子级，折叠分组保持空容器。
    if (expanded) loadGroupChildren(group);
    if (!expanded && children.contains(document.activeElement)) heading.focus();
    heading.setAttribute("aria-expanded", String(expanded));
    children.classList.toggle("is-collapsed", !expanded);
    children.toggleAttribute("inert", !expanded);
    children.setAttribute("aria-hidden", String(!expanded));
    refreshNavHeight(group);
  }
  function collapseSiblingGroups(group) {
    group.parentElement?.querySelectorAll(":scope > .side-nav__group").forEach((sibling) => {
      if (sibling !== group) setGroupExpanded(sibling, false);
    });
  }
  function createSideLink(node, depth) {
    const link = document.createElement("a");
    link.className = "side-nav__link";
    link.href = docUrl(node.path);
    link.dataset.docPath = node.path;
    link.title = node.title;
    applyNavDepth(link, depth);
    applyNodeIconColor(link, node);
    link.innerHTML = iconSvg(node.icon, "side-nav__icon", node.iconColors);
    const label = document.createElement("span");
    label.className = "side-nav__label";
    label.textContent = node.title;
    link.appendChild(label);
    return link;
  }
  function createSideGroup(node, depth) {
    // 只创建分组外壳；直接子级在首次展开时由 loadGroupChildren 迭代加载。
    const group = document.createElement("div");
    group.className = "side-nav__group side-nav__group--dynamic";
    group.dataset.groupPath = node.path;
    const heading = document.createElement("button");
    heading.className = "side-nav__heading";
    heading.type = "button";
    heading.setAttribute("aria-expanded", "false");
    applyNavDepth(heading, depth);
    applyNodeIconColor(heading, node);
    heading.innerHTML = `<span class="side-nav__heading-label">${iconSvg(node.icon, "side-nav__icon", node.iconColors)}</span>`;
    heading.querySelector("span").appendChild(document.createTextNode(node.title));
    heading.insertAdjacentHTML("beforeend", iconSvg("chevron-down", "side-nav__chevron"));
    const children = document.createElement("div");
    children.className = "side-nav__children side-nav__children--dynamic is-collapsed";
    children.id = `nav-group-${encodeURIComponent(node.path)}`;
    children.setAttribute("aria-hidden", "true");
    children.toggleAttribute("inert", true);
    heading.setAttribute("aria-controls", children.id);
    group.append(heading, children);
    groupState.set(group, { node, depth });
    const refreshParent = (event) => {
      if (event.target === children && event.propertyName === "max-height") refreshNavHeight(group);
    };
    children.addEventListener("transitionend", refreshParent);
    children.addEventListener("transitioncancel", refreshParent);
    return group;
  }
  function loadGroupChildren(group) {
    const data = groupState.get(group);
    if (!data || group.dataset.loaded === "true") return;
    const container = group.querySelector(":scope > .side-nav__children");
    if (!container) return;
    const fragment = document.createDocumentFragment();
    for (const child of data.node.children || []) {
      fragment.appendChild(child.type === "directory" ? createSideGroup(child, data.depth + 1) : createSideLink(child, data.depth + 1));
    }
    container.appendChild(fragment);
    group.dataset.loaded = "true";
  }
  function expandAllGroups() {
    // 用队列逐层展开，避免递归；只有展开动作会创建直接子级。
    const queue = directChildGroups($("#sidebar-nav"));
    for (let index = 0; index < queue.length; index += 1) {
      const group = queue[index];
      setGroupExpanded(group, true);
      queue.push(...directChildGroups(group.querySelector(":scope > .side-nav__children")));
    }
  }
  function expandPathGroups(pathValue, collapseSiblings) {
    const parts = String(pathValue || "").split("/").filter(Boolean);
    let container = $("#sidebar-nav");
    let matched = false;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const groupPath = parts.slice(0, index + 1).join("/");
      const group = findDirectGroup(container, groupPath);
      if (!group) break;
      matched = true;
      if (collapseSiblings) collapseSiblingGroups(group);
      if (group.getAttribute("aria-expanded") !== "true") setGroupExpanded(group, true);
      container = group.querySelector(":scope > .side-nav__children");
    }
    return matched;
  }
  function renderSidebar() {
    const site = state.config.site || {};
    const intro = $("#sidebar-intro");
    intro.replaceChildren();
    const eyebrow = document.createElement("span");
    eyebrow.className = "sidebar__eyebrow";
    eyebrow.textContent = site.eyebrow || "DOCUMENTATION";
    const title = document.createElement("h2");
    title.textContent = site.title || "我的文档";
    intro.append(eyebrow, title);
    const nav = $("#sidebar-nav");
    nav.replaceChildren();
    if (!state.tree.length) nav.innerHTML = '<div class="nav-empty">文档目录中还没有 Markdown 文件</div>';
    // 先离屏组装顶层节点再一次性挂载，子级只在展开时加载。
    const fragment = document.createDocumentFragment();
    state.tree.forEach((node) => fragment.appendChild(node.type === "directory" ? createSideGroup(node, 0) : createSideLink(node, 0)));
    nav.appendChild(fragment);
    const indent = Number(config().indent);
    nav.style.setProperty("--nav-indent", `${Number.isFinite(indent) ? Math.max(0, indent) : DEFAULT_NAV_INDENT}px`);
    if (config().expandMode === "accordion") {
      const active = state.currentPath || state.defaultPath || "";
      if (!expandPathGroups(active, true)) {
        const first = directChildGroups(nav)[0];
        if (first) setGroupExpanded(first, true);
      }
    } else {
      expandAllGroups();
    }
    $("#sidebar-footer").replaceChildren();
    syncSidebar();
  }
  function firstDocument(node) {
    if (!node) return null;
    if (node.type === "file") return node;
    // 目录首页优先采用直接子级的 README/index，其他目录落到首篇可见文档。
    const rootChildren = node.children || [];
    const direct = rootChildren.find(isReadmeFile);
    if (direct) return direct;
    const stack = [];
    for (let index = rootChildren.length - 1; index >= 0; index -= 1) stack.push(rootChildren[index]);
    while (stack.length) {
      const current = stack.pop();
      if (current.type === "file") return current;
      const children = current.children || [];
      const readme = children.find(isReadmeFile);
      if (readme) return readme;
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
    }
    return null;
  }
  function renderBreadcrumb(data) {
    const breadcrumb = $("#breadcrumb");
    breadcrumb.replaceChildren();
    const home = document.createElement("a");
    home.href = staticBuildData() ? staticUrl("") : (typeof runtimeUrl === "function" ? runtimeUrl("") : "/");
    home.textContent = "文档";
    breadcrumb.append(home);
    let nodes = state.tree;
    const parts = data.path.split("/");
    parts.slice(0, -1).forEach((part, index) => {
      const groupPath = parts.slice(0, index + 1).join("/");
      const group = nodes.find((node) => node.path === groupPath);
      const destination = group && firstDocument(group);
      const element = document.createElement(destination ? "a" : "span");
      element.textContent = group?.title || part.replace(/[-_]+/g, " ");
      if (destination) { element.href = docUrl(destination.path); element.dataset.docPath = destination.path; }
      breadcrumb.append(document.createTextNode("/"), element);
      nodes = group?.children || [];
    });
    const current = document.createElement("strong");
    current.textContent = data.title;
    current.setAttribute("aria-current", "page");
    breadcrumb.append(document.createTextNode("/"), current);
  }
  function motionBehavior() { return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"; }
  function saveReadingPosition() {
    if (!state.currentDocument || state.failedDocument || $("#doc-content").getAttribute("aria-busy") === "true") return;
    const position = { x: window.scrollX, y: window.scrollY };
    window.history.replaceState({ ...window.history.state, docskitScroll: position }, "");
  }
  function restoreReadingPosition(position, hash) {
    // 历史记录中的阅读位置优先于章节锚点，重新点击章节则使用锚点。
    window.requestAnimationFrame(() => {
      if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) window.scrollTo({ left: Math.max(0, position.x), top: Math.max(0, position.y), behavior: "instant" });
      else scrollToHash(hash, "instant");
    });
  }
  // 目录链接按标题 ID 建立索引；滚动高亮只切换新旧两项，避免每次回调全量查询 DOM。
  const tocLinksById = new Map();
  let activeTocId = "";
  function indexTocLink(link) {
    const id = link.dataset.headingId;
    const links = tocLinksById.get(id);
    if (links) links.push(link);
    else tocLinksById.set(id, [link]);
  }
  function setActiveToc(id) {
    if (id === activeTocId) return;
    for (const link of tocLinksById.get(activeTocId) || []) {
      link.classList.remove("is-active");
      link.removeAttribute("aria-current");
    }
    for (const link of tocLinksById.get(id) || []) {
      link.classList.add("is-active");
      link.setAttribute("aria-current", "location");
    }
    activeTocId = id;
  }
  function releaseTocScroll(requestId = state.tocScrollRequestId) {
    if (requestId !== state.tocScrollRequestId) return;
    window.clearTimeout(tocScrollTimer);
    state.tocScrollTarget = "";
  }
  function interruptTocScroll() {
    if (!state.tocScrollTarget) return;
    state.tocScrollRequestId += 1;
    releaseTocScroll();
  }
  function scheduleTocScrollRelease() {
    if (!state.tocScrollTarget) return;
    window.clearTimeout(tocScrollTimer);
    const requestId = state.tocScrollRequestId;
    // 页尾可能无法把目标送入观察区域，滚动稳定后必须恢复普通目录追踪。
    tocScrollTimer = window.setTimeout(() => releaseTocScroll(requestId), TOC_SCROLL_IDLE_MS);
  }
  function navigateToHeading(id, href) {
    const target = document.getElementById(id);
    if (!target) return;
    state.tocScrollTarget = id;
    const requestId = ++state.tocScrollRequestId;
    window.clearTimeout(tocScrollTimer);
    setActiveToc(id);
    saveReadingPosition();
    window.history.pushState({}, "", href || `#${encodeURIComponent(id)}`);
    // 先将焦点移到正文，避免关闭目录后仍停留在不可见的链接中。
    if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    if (mobileToc) mobileToc.open = false;
    window.requestAnimationFrame(() => {
      if (requestId !== state.tocScrollRequestId || state.tocScrollTarget !== id) return;
      target.scrollIntoView({ behavior: motionBehavior(), block: "start" });
      scheduleTocScrollRelease();
    });
  }
  function renderToc(headings) {
    releaseTocScroll();
    state.tocScrollRequestId += 1;
    tocLinksById.clear();
    activeTocId = "";
    const visible = (headings || []).filter((heading) => heading.level >= 2 && heading.level <= 4);
    if (mobileToc) {
      // 保留同一个目录节点；切换文档清理正文后再接到新首屏下方。
      const header = $("#doc-content .doc-header");
      if (header) header.after(mobileToc);
      else $("#doc-content").before(mobileToc);
      mobileToc.hidden = !visible.length;
      mobileToc.open = false;
    }
    for (const list of [$("#toc-list"), $("#mobile-toc-list")].filter(Boolean)) {
      list.replaceChildren();
      if (!visible.length) list.innerHTML = '<span class="toc-empty">当前页面没有小节</span>';
      visible.forEach((heading) => {
        const link = document.createElement("a");
        link.className = "toc__link";
        link.href = `#${encodeURIComponent(heading.id)}`;
        link.dataset.headingId = heading.id;
        link.style.setProperty("--toc-level", Math.max(0, heading.level - 2));
        link.textContent = heading.title;
        link.addEventListener("click", (event) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          navigateToHeading(heading.id, link.getAttribute("href"));
        });
        indexTocLink(link);
        list.appendChild(link);
      });
    }
  }
  function observeHeadings() {
    state.headingObserver?.disconnect();
    const headings = Array.from($("#doc-content").querySelectorAll("h2[id], h3[id], h4[id]"));
    if (!headings.length || typeof window.IntersectionObserver !== "function") return;
    state.headingObserver = new window.IntersectionObserver((entries) => {
      const requested = entries.find((entry) => entry.isIntersecting && entry.target.id === state.tocScrollTarget);
      if (requested) { releaseTocScroll(); setActiveToc(requested.target.id); return; }
      if (state.tocScrollTarget) return;
      const current = entries.filter((entry) => entry.isIntersecting).sort((left, right) => right.intersectionRatio - left.intersectionRatio)[0];
      if (current) setActiveToc(current.target.id);
    }, { rootMargin: "-96px 0px -62% 0px", threshold: [0, .2, .5, .9] });
    headings.forEach((heading) => state.headingObserver.observe(heading));
  }
  function scrollToHash(value, behavior) {
    const raw = String(value || "").replace(/^#/, "");
    if (!raw) { window.scrollTo({ top: 0, behavior: behavior || "instant" }); return; }
    let id = raw;
    try { id = decodeURIComponent(raw); } catch { /* 不合法编码保留原锚点。 */ }
    document.getElementById(id)?.scrollIntoView({ behavior: behavior === "smooth" ? motionBehavior() : behavior || motionBehavior(), block: "start" });
  }
  function setActiveNav(pathValue) {
    // 先沿目标路径迭代展开父级，懒加载后活动文档链接才存在于 DOM 中。
    expandPathGroups(pathValue, config().expandMode === "accordion");
    let active;
    document.querySelectorAll(".side-nav__link[data-doc-path]").forEach((link) => {
      const selected = link.dataset.docPath === pathValue;
      link.classList.toggle("is-active", selected);
      if (selected) { link.setAttribute("aria-current", "page"); active = link; }
      else link.removeAttribute("aria-current");
    });
    document.querySelectorAll(".side-nav__group[data-group-path]").forEach((group) => {
      if (pathValue.startsWith(`${group.dataset.groupPath}/`) && group.getAttribute("aria-expanded") !== "true") {
        if (config().expandMode === "accordion") collapseSiblingGroups(group);
        setGroupExpanded(group, true);
      }
    });
    if (active?.scrollIntoView && !sidebar.hasAttribute("inert")) window.requestAnimationFrame(() => active.scrollIntoView({ block: "nearest", inline: "nearest" }));
  }
  function syncSidebar() {
    const mobile = window.innerWidth <= MOBILE_WIDTH;
    const open = mobile && sidebar.classList.contains("is-open");
    sidebar.toggleAttribute("inert", mobile && !open);
    sidebar.setAttribute("aria-hidden", String(mobile && !open));
    for (const target of [$("main"), $(".toc")].filter(Boolean)) target.toggleAttribute("inert", open);
    document.body.classList.toggle("is-sidebar-open", open);
    if (!mobile) {
      sidebar.classList.remove("is-open");
      overlay.classList.remove("is-open");
      $('[data-action="toggle-sidebar"]')?.setAttribute("aria-expanded", "false");
      sidebarPreviousFocus = null;
    }
  }
  function toggleSidebar(force, restoreFocus = true) {
    const trigger = $('[data-action="toggle-sidebar"]');
    const open = typeof force === "boolean" ? force : !sidebar.classList.contains("is-open");
    if (open) closeMenus();
    if (open && !sidebar.classList.contains("is-open")) sidebarPreviousFocus = document.activeElement;
    sidebar.classList.toggle("is-open", open);
    overlay.classList.toggle("is-open", open);
    trigger?.setAttribute("aria-expanded", String(open));
    syncSidebar();
    if (open && window.innerWidth <= MOBILE_WIDTH) sidebar.querySelector('a:not([inert] a), button:not([inert] button)')?.focus();
    if (!open && sidebarPreviousFocus) {
      const previous = sidebarPreviousFocus;
      sidebarPreviousFocus = null;
      if (restoreFocus && document.contains(previous)) previous.focus();
    }
  }
  function renderTopbarMenu(links, appendLink) {
    const menu = $("#mobile-topbar-links");
    const trigger = $('[data-action="toggle-topbar-menu"]');
    if (!menu || !trigger) return;
    menu.replaceChildren();
    links.forEach((link) => appendLink(menu, link));
    menu.querySelectorAll(".topbar-link").forEach((link) => { link.className = "mobile-topbar-link"; });
    trigger.hidden = !menu.children.length;
    menu.hidden = true;
  }
  function closeMenus() {
    const menu = $("#mobile-topbar-links");
    const focusedLink = menu?.contains(document.activeElement) ? document.activeElement.closest("a") : null;
    if (menu) menu.hidden = true;
    const trigger = $('[data-action="toggle-topbar-menu"]');
    trigger?.setAttribute("aria-expanded", "false");
    if (focusedLink) {
      // 横向扩大后更多按钮已隐藏，焦点接续到对应的桌面链接。
      const desktopLink = Array.from(document.querySelectorAll(".topbar-link")).find((link) => link.href === focusedLink.href);
      const destination = window.innerWidth > COMPACT_TOPBAR_WIDTH ? desktopLink || $(".brand") : trigger;
      destination?.focus({ preventScroll: true });
    }
  }
  function toggleTopbarMenu() {
    const menu = $("#mobile-topbar-links");
    const trigger = $('[data-action="toggle-topbar-menu"]');
    if (!menu || !trigger) return;
    if (!menu.hidden) { closeMenus(); return; }
    toggleSidebar(false, false);
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    menu.querySelector("a")?.focus();
  }
  function handleKeydown(event) {
    if (!event.defaultPrevented && SCROLL_KEYS.has(event.key) && !event.target.closest?.("input, textarea, select, button, [contenteditable]:not([contenteditable='false'])")) interruptTocScroll();
    if (event.key === "Escape") {
      if ($( "#mobile-topbar-links") && !$("#mobile-topbar-links").hidden) {
        closeMenus();
      }
      toggleSidebar(false);
    }
    if (event.key !== "Tab" || window.innerWidth > MOBILE_WIDTH || !sidebar.classList.contains("is-open")) return;
    const focusable = [$('[data-action="toggle-sidebar"]'), ...sidebar.querySelectorAll("a[href], button")].filter((element) => element && !element.closest("[inert]") && !element.hidden);
    const index = focusable.indexOf(document.activeElement);
    event.preventDefault();
    focusable[(index + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length]?.focus();
  }
  // iconClass 非空时按纯图标按钮渲染复制反馈，用图标和可访问名称替代可见文字。
  function bindCopyFeedback(button, value, successMessage, errorMessage, iconClass = "") {
    const original = { html: button.innerHTML, label: button.getAttribute("aria-label"), title: button.title };
    let copying = false;
    let resetTimer;
    const update = (phase, label, icon) => {
      button.dataset.copyState = phase;
      if (iconClass) {
        button.innerHTML = iconSvg(icon, iconClass);
        button.setAttribute("aria-label", `${original.label}：${label}`);
      } else button.textContent = label;
      button.title = label;
    };
    button.addEventListener("click", async () => {
      if (copying) return;
      copying = true;
      window.clearTimeout(resetTimer);
      button.setAttribute("aria-busy", "true");
      update("pending", "正在复制…", "clock");
      let success = false;
      try { await copyTextToClipboard(value()); success = true; }
      catch { /* 错误同时呈现在操作按钮及站点消息区域，方便就地重试。 */ }
      finally { copying = false; button.removeAttribute("aria-busy"); }
      // 已离开的文档不再显示过期复制反馈。
      if (!button.isConnected) return;
      update(success ? "success" : "error", success ? "已复制" : "复制失败", success ? "check" : "x-circle");
      showToast(success ? successMessage : errorMessage, success ? undefined : "error");
      resetTimer = window.setTimeout(() => {
        button.innerHTML = original.html;
        button.title = original.title;
        if (original.label !== null) button.setAttribute("aria-label", original.label);
        button.removeAttribute("data-copy-state");
      }, COPY_FEEDBACK_MS);
    });
  }
  function renderReadingTools(data) {
    const article = $("#doc-content");
    renderCodeGroups(article);
    // 页面级操作以图标形式固定在面包屑行右侧；每次切换文档整组重建，避免残留上一页的操作。
    const actions = $("#page-actions");
    actions.replaceChildren();
    if (typeof data.markdown === "string") {
      const copy = document.createElement("button");
      copy.type = "button";
      copy.dataset.action = "copy-markdown";
      copy.className = "page-action";
      copy.setAttribute("aria-label", "复制 Markdown");
      copy.title = "复制 Markdown";
      copy.innerHTML = iconSvg("copy", "page-action__icon");
      bindCopyFeedback(copy, () => data.markdown, "Markdown 已复制", "复制失败，请下载 Markdown", "page-action__icon");
      actions.appendChild(copy);
    }
    if (data.markdownUrl) {
      const download = document.createElement("a");
      download.className = "page-action";
      download.href = data.markdownUrl;
      download.download = data.path.split("/").at(-1);
      download.setAttribute("aria-label", "下载 Markdown");
      download.title = "下载 Markdown";
      download.innerHTML = iconSvg("download", "page-action__icon");
      actions.appendChild(download);
    }
    const print = document.createElement("button");
    print.type = "button";
    print.dataset.action = "print-document";
    print.className = "page-action";
    print.setAttribute("aria-label", "打印或导出 PDF");
    print.title = "打印或导出 PDF";
    print.innerHTML = iconSvg("printer", "page-action__icon");
    actions.appendChild(print);
    const exportHtml = document.createElement("button");
    exportHtml.type = "button";
    exportHtml.dataset.action = "export-html";
    exportHtml.className = "page-action";
    exportHtml.setAttribute("aria-label", "导出为 HTML");
    exportHtml.title = "导出为 HTML";
    exportHtml.innerHTML = iconSvg("file-down", "page-action__icon");
    actions.appendChild(exportHtml);
    if (data.apiReference) {
      const api = document.createElement("a");
      api.className = "page-action page-action--accent";
      api.href = "#docskit-api-reference";
      api.setAttribute("aria-label", "查看 API 与在线调试");
      api.title = "查看 API 与在线调试";
      api.innerHTML = iconSvg("terminal", "page-action__icon");
      actions.appendChild(api);
    }
    // 没有可执行操作时不占位，保持面包屑右侧留白。
    window.DocsKitLibrary?.renderActions?.(actions, { path: data.path, title: data.title });
    window.DocsKitFind?.renderAction?.(actions);
    actions.hidden = actions.children.length === 0;
    const flattened = [];
    const stack = [];
    for (let index = state.tree.length - 1; index >= 0; index -= 1) stack.push(state.tree[index]);
    while (stack.length) {
      const node = stack.pop();
      if (node.type === "directory") {
        const children = node.children || [];
        for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
      } else flattened.push(node);
    }
    const index = flattened.findIndex((node) => node.path === data.path);
    const pagination = document.createElement("nav");
    pagination.className = "doc-pagination";
    pagination.setAttribute("aria-label", "相邻文档");
    for (const [offset, relation, label] of [[-1, "prev", "上一篇"], [1, "next", "下一篇"]]) {
      const node = index >= 0 ? flattened[index + offset] : null;
      if (!node) continue;
      const link = document.createElement("a");
      link.href = docUrl(node.path);
      link.dataset.docPath = node.path;
      link.rel = relation;
      const caption = document.createElement("span");
      caption.textContent = label;
      const title = document.createElement("strong");
      title.textContent = node.title;
      link.append(caption, title);
      pagination.appendChild(link);
    }
    if (pagination.children.length) article.appendChild(pagination);
    article.querySelectorAll(".doc-header h1[id], .markdown-body h1[id], .markdown-body h2[id], .markdown-body h3[id], .markdown-body h4[id]").forEach((heading) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "heading-copy";
      button.dataset.action = "copy-heading-link";
      button.setAttribute("aria-label", `复制“${heading.textContent}”章节链接`);
      button.title = "复制章节链接";
      button.innerHTML = iconSvg("link", "heading-copy__icon");
      bindCopyFeedback(button, () => new URL(docUrl(data.path, encodeURIComponent(heading.id)), window.location.href).href, "章节链接已复制", "复制失败，请复制地址栏链接", "heading-copy__icon");
      heading.appendChild(button);
    });
  }

  function renderCodeGroups(article) {
    const groups = Array.from(article.querySelectorAll(".markdown-code-group"));
    const keyOf = (group) => group.dataset.codeGroup || "default";
    const storageKey = (group) => `docs-code-language:${keyOf(group)}`;
    const tabsOf = (group) => Array.from(group.querySelectorAll("[data-code-tab]"));
    const select = (group, tab) => {
      tabsOf(group).forEach((candidate) => {
        const selected = candidate === tab;
        candidate.setAttribute("aria-selected", String(selected));
        candidate.tabIndex = selected ? 0 : -1;
        const panel = document.getElementById(candidate.getAttribute("aria-controls"));
        if (panel && group.contains(panel)) panel.hidden = !selected;
      });
    };
    const activate = (group, tab, focus) => {
      const language = tab.dataset.codeLanguage;
      // 当前组按具体标签切换；其他组只同步语言，不覆盖同语言下已经选择的示例。
      select(group, tab);
      for (const related of groups.filter((entry) => entry !== group && keyOf(entry) === keyOf(group))) {
        const matches = tabsOf(related).filter((candidate) => candidate.dataset.codeLanguage === language);
        const match = matches.find((candidate) => candidate.getAttribute("aria-selected") === "true") || matches[0];
        if (match) select(related, match);
      }
      // 仅记录展示语言，不保存文档内容、请求参数或任何凭据。
      try { window.localStorage.setItem(storageKey(group), language); } catch { /* 隐私模式中保留本页切换。 */ }
      if (focus) tab.focus();
    };
    for (const group of groups) {
      const tabs = tabsOf(group);
      let preferred;
      try { preferred = window.localStorage.getItem(storageKey(group)); } catch { /* 存储不可用时使用默认语言。 */ }
      const selected = tabs.find((tab) => tab.dataset.codeLanguage === preferred) || tabs.find((tab) => tab.getAttribute("aria-selected") === "true") || tabs[0];
      if (selected) select(group, selected);
      tabs.forEach((tab, index) => {
        tab.addEventListener("click", () => activate(group, tab, false));
        tab.addEventListener("keydown", (event) => {
          const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index - 1 + tabs.length) % tabs.length : -1;
          if (next < 0) return;
          event.preventDefault();
          activate(group, tabs[next], true);
        });
      });
    }
  }
  window.addEventListener("resize", () => { syncSidebar(); if (window.innerWidth > COMPACT_TOPBAR_WIDTH) closeMenus(); });
  if ("scrollRestoration" in window.history) window.history.scrollRestoration = "manual";
  let saveScheduled = false;
  window.addEventListener("scroll", () => {
    scheduleTocScrollRelease();
    if (saveScheduled) return;
    saveScheduled = true;
    window.requestAnimationFrame(() => { saveScheduled = false; saveReadingPosition(); });
  }, { passive: true });
  window.addEventListener("scrollend", () => releaseTocScroll());
  window.addEventListener("wheel", interruptTocScroll, { passive: true });
  window.addEventListener("touchmove", interruptTocScroll, { passive: true });
  window.addEventListener("pagehide", saveReadingPosition);
  document.addEventListener("click", (event) => {
    if (event.target.closest("#mobile-topbar-links a") || !event.target.closest("#mobile-topbar-links, [data-action='toggle-topbar-menu']")) closeMenus();
  });
  return { renderSidebar, renderBreadcrumb, renderToc, observeHeadings, scrollToHash, setActiveNav, setGroupExpanded, collapseSiblingGroups, toggleSidebar, renderTopbarMenu, toggleTopbarMenu, closeMenus, handleKeydown, renderReadingTools, saveReadingPosition, restoreReadingPosition };
});
