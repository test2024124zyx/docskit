/* 收藏与最近浏览：保存在本机浏览器，提供顶栏入口和文档操作按钮。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitLibrary = api;
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";
  const FAVORITES_KEY = "docs-favorites";
  const RECENT_KEY = "docs-recent-visits";
  const MAX_RECENT = 10;
  let configuredScope = "";
  let panel = null;
  let panelTrigger = null;
  let outsideHandler = null;
  let escapeHandler = null;

  function normalizeSiteScope(value) {
    const raw = String(value || "").trim().replace(/\\/g, "/").split(/[?#]/)[0];
    if (!raw || raw === "/") return "/";
    const cleaned = raw.replace(/^\/+|\/+$/g, "");
    return cleaned ? `/${cleaned}/` : "/";
  }

  function inferScopeFromLocation() {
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
    const dir = pathname.endsWith("/") ? pathname : pathname.slice(0, pathname.lastIndexOf("/") + 1);
    return normalizeSiteScope(dir || "/");
  }

  function getSiteScope() {
    if (configuredScope) return configuredScope;
    if (typeof root.DocsKitSiteScope === "string" && root.DocsKitSiteScope.trim()) {
      return normalizeSiteScope(root.DocsKitSiteScope);
    }
    return inferScopeFromLocation();
  }

  function setSiteScope(scope) {
    configuredScope = scope ? normalizeSiteScope(scope) : "";
    return getSiteScope();
  }

  function scopedKey(baseKey) {
    const scope = getSiteScope();
    // 根站点保持旧键名兼容；非根子路径站点按基路径分区隔离，避免同源多站点串库。
    return scope === "/" ? baseKey : `${baseKey}:${scope}`;
  }

  function readListFromKey(key) {
    try {
      const parsed = JSON.parse(root.localStorage.getItem(key) || "[]");
      return Array.isArray(parsed)
        ? parsed.filter((item) => item && typeof item.path === "string" && typeof item.title === "string")
        : [];
    } catch { return []; }
  }

  function readList(baseKey) {
    return readListFromKey(scopedKey(baseKey));
  }

  function writeList(baseKey, list) {
    try { root.localStorage.setItem(scopedKey(baseKey), JSON.stringify(list)); } catch { /* 隐私模式只保留当前页面效果 */ }
  }

  function listFavorites() { return readList(FAVORITES_KEY); }
  function listRecent() { return readList(RECENT_KEY); }
  function listLegacyFavorites() { return readListFromKey(FAVORITES_KEY); }
  function listLegacyRecent() { return readListFromKey(RECENT_KEY); }
  function isFavorite(path) { return listFavorites().some((item) => item.path === path); }

  function toggleFavorite(entry) {
    if (!entry || typeof entry.path !== "string") return false;
    const favorites = listFavorites();
    const exists = favorites.some((item) => item.path === entry.path);
    const next = exists
      ? favorites.filter((item) => item.path !== entry.path)
      : [{ path: entry.path, title: entry.title || entry.path }, ...favorites];
    writeList(FAVORITES_KEY, next);
    return !exists;
  }

  function removeFavorite(path) {
    writeList(FAVORITES_KEY, listFavorites().filter((item) => item.path !== path));
  }

  function recordVisit(entry) {
    if (!entry || typeof entry.path !== "string") return;
    const recent = listRecent().filter((item) => item.path !== entry.path);
    recent.unshift({ path: entry.path, title: entry.title || entry.path, visitedAt: Date.now() });
    writeList(RECENT_KEY, recent.slice(0, MAX_RECENT));
  }

  function navigate(path) {
    if (typeof root.DocsKitNavigate === "function") root.DocsKitNavigate(path);
  }

  function icon(name) {
    return root.iconSvg ? root.iconSvg(name, "page-action__icon") : '<span aria-hidden="true">★</span>';
  }

  function buildItem(entry, removable) {
    const document = root.document;
    const item = document.createElement("div");
    item.className = "library-item";
    const main = document.createElement("button");
    main.type = "button";
    main.className = "library-item__main";
    main.dataset.libraryPath = entry.path;
    const title = document.createElement("strong");
    title.textContent = entry.title || entry.path;
    const path = document.createElement("small");
    path.textContent = entry.path;
    main.append(title, path);
    main.addEventListener("click", () => { closePanel(); navigate(entry.path); });
    item.append(main);
    if (removable) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "library-item__remove";
      remove.setAttribute("aria-label", `取消收藏 ${entry.title || entry.path}`);
      remove.textContent = "×";
      remove.addEventListener("click", () => {
        removeFavorite(entry.path);
        updateActionButtons();
        renderPanelContent();
      });
      item.append(remove);
    }
    return item;
  }

  function renderList(container, entries, emptyText, removable) {
    container.replaceChildren();
    if (!entries.length) {
      const empty = root.document.createElement("p");
      empty.className = "library-panel__empty";
      empty.textContent = emptyText;
      container.append(empty);
      return;
    }
    for (const entry of entries) container.append(buildItem(entry, removable));
  }

  function renderPanelContent() {
    if (!panel) return;
    renderList(panel.querySelector('[data-library-list="favorites"]'), listFavorites(), "还没有收藏文档", true);
    renderList(panel.querySelector('[data-library-list="recent"]'), listRecent(), "还没有浏览记录", false);
  }

  function releaseDismissListeners() {
    if (outsideHandler) { root.document.removeEventListener("click", outsideHandler); outsideHandler = null; }
    if (escapeHandler) { root.document.removeEventListener("keydown", escapeHandler); escapeHandler = null; }
  }

  function closePanel() {
    if (!panel) return;
    panel.hidden = true;
    releaseDismissListeners();
    panelTrigger?.focus?.({ preventScroll: true });
    panelTrigger = null;
  }

  function buildPanel() {
    if (panel && panel.isConnected) return panel;
    const element = (tag) => root.document.createElement(tag);
    panel = element("div");
    panel.className = "library-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "我的文档");
    panel.hidden = true;

    const header = element("div");
    header.className = "library-panel__header";
    const title = element("strong");
    title.textContent = "我的文档";
    const close = element("button");
    close.type = "button";
    close.className = "library-panel__close";
    close.setAttribute("aria-label", "关闭我的文档");
    close.textContent = "×";
    close.addEventListener("click", closePanel);
    header.append(title, close);

    const favoritesSection = element("section");
    favoritesSection.className = "library-panel__section";
    const favoritesHeading = element("div");
    favoritesHeading.className = "library-panel__heading";
    const favoritesTitle = element("span");
    favoritesTitle.textContent = "收藏";
    favoritesHeading.append(favoritesTitle);
    const favoritesList = element("div");
    favoritesList.className = "library-panel__list";
    favoritesList.dataset.libraryList = "favorites";
    favoritesSection.append(favoritesHeading, favoritesList);

    const recentSection = element("section");
    recentSection.className = "library-panel__section";
    const recentHeading = element("div");
    recentHeading.className = "library-panel__heading";
    const recentTitle = element("span");
    recentTitle.textContent = "最近浏览";
    const clear = element("button");
    clear.type = "button";
    clear.className = "library-panel__clear";
    clear.textContent = "清空";
    clear.addEventListener("click", () => { writeList(RECENT_KEY, []); renderPanelContent(); });
    recentHeading.append(recentTitle, clear);
    const recentList = element("div");
    recentList.className = "library-panel__list";
    recentList.dataset.libraryList = "recent";
    recentSection.append(recentHeading, recentList);

    panel.append(header, favoritesSection, recentSection);
    root.document.body.append(panel);
    return panel;
  }

  function openPanel(trigger) {
    buildPanel();
    // 重复打开复用单一对话框，先清理旧监听再注册，避免重复节点与监听泄漏。
    releaseDismissListeners();
    panelTrigger = trigger || null;
    renderPanelContent();
    panel.hidden = false;
    outsideHandler = (event) => {
      if (panel.contains(event.target) || trigger?.contains?.(event.target)) return;
      closePanel();
    };
    escapeHandler = (event) => { if (event.key === "Escape") closePanel(); };
    root.document.addEventListener("click", outsideHandler);
    root.document.addEventListener("keydown", escapeHandler);
    panel.querySelector(".library-item__main")?.focus?.({ preventScroll: true });
  }

  function updateActionButtons() {
    for (const button of root.document.querySelectorAll('[data-action="toggle-favorite"]')) {
      const active = isFavorite(button.dataset.libraryPath);
      button.classList.toggle("is-active", active);
      const label = active ? "取消收藏" : "收藏文档";
      button.setAttribute("aria-label", label);
      button.title = label;
      button.innerHTML = icon(active ? "bookmark-check" : "bookmark");
    }
  }

  function renderActions(container, entry) {
    if (!container || !entry || typeof entry.path !== "string") return;
    const button = root.document.createElement("button");
    button.type = "button";
    button.className = "page-action";
    button.dataset.action = "toggle-favorite";
    button.dataset.libraryPath = entry.path;
    button.addEventListener("click", () => {
      toggleFavorite(entry);
      updateActionButtons();
      renderPanelContent();
    });
    container.append(button);
    updateActionButtons();
  }

  function renderTopbar(container) {
    if (!container) return;
    const button = root.document.createElement("button");
    button.type = "button";
    button.className = "library-button icon-button";
    button.dataset.action = "open-library";
    button.setAttribute("aria-label", "我的文档");
    button.title = "收藏与最近浏览";
    button.innerHTML = root.iconSvg ? root.iconSvg("bookmark", "library-icon") : '<span aria-hidden="true">★</span>';
    button.addEventListener("click", () => openPanel(button));
    container.append(button);
  }

  return {
    renderTopbar,
    renderActions,
    recordVisit,
    toggleFavorite,
    removeFavorite,
    isFavorite,
    listFavorites,
    listRecent,
    listLegacyFavorites,
    listLegacyRecent,
    getSiteScope,
    setSiteScope
  };
});
