(function () {
  const body = document.body;
  // 文档代码块与 API 请求示例共用同一套结构、分行和复制实现。
  const codeBlock = window.DocsKitCodeBlockCore;
  const state = {
    config: null,
    staticBuild: null,
    tree: [],
    documents: [],
    currentPath: "",
    currentDocument: null,
    searchResults: [],
    selectedSearchIndex: 0,
    searchTimer: null,
    headingObserver: null,
    tocScrollTarget: "",
    tocScrollRequestId: 0,
    mermaidPromise: null,
    hljsPromise: null,
    staticSearchPromise: null,
    documentRequestId: 0,
    documentAbortController: null,
    searchRequestId: 0,
    searchAbortController: null,
    searchPreviousFocus: null
  };
  let iconGradientSequence = 0;
  const THEME_STORAGE_KEY = "docs-theme";
  let explicitTheme = "";
  let systemThemeQuery = null;
  // 站内切换文档时复用已渲染数据，返回上一页无需重新请求。
  // 站点约定修改文档后刷新页面，刷新即清空缓存，不会展示陈旧内容。
  const DOCUMENT_CACHE_LIMIT = 30;
  const documentCache = new Map();

  function readCachedDocument(pathValue) {
    const cached = documentCache.get(pathValue);
    if (!cached) return null;
    // 命中后移到队尾，按最近使用顺序淘汰。
    documentCache.delete(pathValue);
    documentCache.set(pathValue, cached);
    return cached;
  }

  function rememberDocument(documentData) {
    if (!documentData || !documentData.path) return;
    documentCache.delete(documentData.path);
    documentCache.set(documentData.path, documentData);
    while (documentCache.size > DOCUMENT_CACHE_LIMIT) documentCache.delete(documentCache.keys().next().value);
  }

  const $ = (selector) => document.querySelector(selector);
  const sidebar = $("#sidebar");
  const overlay = $(".mobile-overlay");
  const searchModal = $(".search-modal");
  const searchInput = $("#search-input");
  const searchResults = $("#search-results");
  const toastRegion = $(".toast-region");
  const createNavigation = window.DocsKitNavigation || (typeof require === "function" ? require("./client-navigation.js") : null);
  const navigation = createNavigation({ state, window, document, docUrl, staticBuildData, staticUrl, runtimeUrl, iconSvg, copyTextToClipboard, showToast });
  const { renderSidebar, renderBreadcrumb, renderToc, observeHeadings, scrollToHash, setActiveNav, setGroupExpanded, collapseSiblingGroups, toggleSidebar } = navigation;
  const createSearch = window.DocsKitSearchUI || (typeof require === "function" ? require("./client-search.js") : null);
  const { openSearch, closeSearch } = createSearch({ state, window, document, docUrl, iconSvg, escapeHtml, requestJson, staticBuildData, staticUrl, runtimeUrl, createAbortController, loadDocument, beforeOpen: () => { navigation.closeMenus(); toggleSidebar(false); } });

  const ICON_PATHS = {
    "file-text": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
    "file-plus": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M12 18v-6M9 15h6"/>',
    "file-code": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M10 13l-2 2 2 2M14 13l2 2-2 2"/>',
    "file-down": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M12 18v-6M9 15l3 3 3-3"/>',
    printer: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8" rx="1"/>',
    maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/>',
    // 文档和目录图标扩展，供默认策略和配置文件共同使用。
    "file-markdown": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13l2 3 2-5 2 5 2-3"/>',
    "file-check": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 16l2 2 5-5"/>',
    "file-cog": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M12 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM12 11v1M12 18v1M6.8 14l.9.5M16.3 14l-.9.5"/>',
    "file-search": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M10.5 17a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM13 15l2 2"/>',
    "file-heart": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M12 18s-4-2.2-4-4.6A2.4 2.4 0 0 1 12 12a2.4 2.4 0 0 1 4 1.4C16 15.8 12 18 12 18Z"/>',
    "file-warning": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M12 12v3M12 18h.01"/>',
    "file-lock": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M9 15h6v5H9zM10 15v-2a2 2 0 0 1 4 0v2"/>',
    folder: '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/>',
    "folder-open": '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v1H6a2 2 0 0 0-1.9 1.4L3 14Z"/><path d="M3 14h17l-1.2 4.2A2.5 2.5 0 0 1 16.4 20H6a3 3 0 0 1-2.9-3.8Z"/>',
    "folder-plus": '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/><path d="M12 17v-6M9 14h6"/>',
    "folder-tree": '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/><path d="M12 10v8M8 13h8M8 13v3M16 13v3"/>',
    "folder-cog": '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/><path d="M12 16a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM12 10v1M12 17v1M8.8 12.5l.9.5M15.2 12.5l-.9.5"/>',
    "folder-search": '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/><circle cx="11" cy="13" r="3"/><path d="m13.2 15.2 2.3 2.3"/>',
    "folder-check": '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/><path d="m8 14 2.5 2.5L16 11"/>',
    "folder-git-2": '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/><circle cx="9" cy="13" r="1.5"/><circle cx="15" cy="13" r="1.5"/><path d="M10.5 13h3M9 14.5v2M15 14.5v2"/>',
    "folder-heart": '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/><path d="M12 17s-3-1.7-3-3.6A1.9 1.9 0 0 1 12 12a1.9 1.9 0 0 1 3 1.4C15 15.3 12 17 12 17Z"/>',
    "folder-key": '<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"/><circle cx="10" cy="14" r="2"/><path d="m11.5 15.5 3 3M13.5 17.5l1-1"/>',
    home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/><path d="M9 21v-7h6v7"/>',
    bookmark: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z"/>',
    archive: '<path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4"/>',
    package: '<path d="m16.5 9.4-9-5.19M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="M3.3 7 12 12l8.7-5M12 22V12"/>',
    rocket: '<path d="M14.5 4.5C17 2 21 3 21 3s1 4-1.5 6.5L14 15l-5-5Z"/><path d="m9 10-4.5.5L2 13l5 1M14 15l-.5 4.5L11 22l-1-5"/><circle cx="16.5" cy="7.5" r="1.5"/><path d="m7 17-2 2"/>',
    blocks: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    "layout-dashboard": '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="4" rx="1"/><rect x="14" y="11" width="7" height="10" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
    table: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>',
    "book-open": '<path d="M2 4.5A2.5 2.5 0 0 1 4.5 2H11v18H4.5A2.5 2.5 0 0 0 2 22Z"/><path d="M22 4.5A2.5 2.5 0 0 0 19.5 2H13v18h6.5a2.5 2.5 0 0 1 2.5 2Z"/>',
    "code-2": '<path d="m8 9-4 3 4 3M16 9l4 3-4 3M14 5l-4 14"/>',
    terminal: '<path d="m4 17 6-6-6-6M12 19h8"/>',
    braces: '<path d="M8 3H7a2 2 0 0 0-2 2v3a2 2 0 0 1-2 2 2 2 0 0 1 2 2v3a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v3a2 2 0 0 0 2 2 2 2 0 0 0-2 2v3a2 2 0 0 1-2 2h-1"/>',
    "mouse-pointer-2": '<path d="m4 4 6.9 16.4 2.2-6.4 6.4-2.2Z"/><path d="m13 13 6 6"/>',
    "pencil-line": '<path d="m12 20 9-9-3-3-9 9-1 4Z"/><path d="m15 5 3 3M4 4h6M4 8h4M4 12h4"/>',
    "sticky-note": '<path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11l5-5V5a2 2 0 0 0-2-2Z"/><path d="M15 21v-5a1 1 0 0 1 1-1h5"/>',
    zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9-11A1 1 0 0 1 14 2v7h6a1 1 0 0 1 .78 1.63l-9 11A1 1 0 0 1 10 21v-7Z"/>',
    settings: '<path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"/><path d="m19.4 15 .1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.8 1.8 0 0 0-3.1 1.3v.2a2 2 0 1 1-4 0v-.2a1.8 1.8 0 0 0-3.1-1.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.8 1.8 0 0 0 2.3 12a1.8 1.8 0 0 0 1.3-3.1l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.8 1.8 0 0 0 9.5 4.8v-.2a2 2 0 1 1 4 0v.2a1.8 1.8 0 0 0 3.1 1.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.8 1.8 0 0 0 20.7 12a1.8 1.8 0 0 0-1.3 3Z"/>',
    database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3"/>',
    server: '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01M6 18h.01"/>',
    cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
    box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>',
    layers: '<path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 17l9 5 9-5"/>',
    network: '<rect width="6" height="6" x="9" y="2" rx="1"/><rect width="6" height="6" x="2" y="16" rx="1"/><rect width="6" height="6" x="16" y="16" rx="1"/><path d="M12 8v4M12 12H5v4M12 12h7v4"/>',
    workflow: '<rect width="6" height="5" x="2" y="3" rx="1"/><rect width="6" height="5" x="16" y="16" rx="1"/><rect width="6" height="5" x="2" y="16" rx="1"/><path d="M8 5.5h5a3 3 0 0 1 3 3V16M8 18.5h5"/>',
    component: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/><path d="M14 14h7v7h-7z"/>',
    brackets: '<path d="M8 4H5v16h3M16 4h3v16h-3M10 8l4 8M14 8l-4 8"/>',
    binary: '<path d="M7 5H5v5h2a2 2 0 1 1-2 2M17 5h-2l2 7h-3M16 5h2v14M5 19h14"/>',
    cpu: '<rect width="12" height="12" x="6" y="6" rx="2"/><path d="M9 9h6v6H9zM9 1v5M15 1v5M9 18v5M15 18v5M1 9h5M1 15h5M18 9h5M18 15h5"/>',
    wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18a2 2 0 1 0 2.8 2.8l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.7 2.7-2.8-.9-.9-2.8Z"/>',
    "tool-case": '<rect width="18" height="14" x="3" y="7" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18M10 12v3h4v-3"/>',
    monitor: '<rect width="18" height="13" x="3" y="3" rx="2"/><path d="M8 21h8M12 16v5"/>',
    smartphone: '<rect width="12" height="20" x="6" y="2" rx="2"/><path d="M10 18h4M11 5h2"/>',
    map: '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3Z"/><path d="M9 3v15M15 6v15"/>',
    megaphone: '<path d="m3 11 16-6v14L3 13v-2ZM3 13l2 7h4l-2-6M19 9a3 3 0 0 1 0 6"/>',
    pin: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8.5M3 3v5.5h5.5M12 7v5l3 2"/>',
    "circle-help": '<circle cx="12" cy="12" r="9"/><path d="M9.6 9a2.5 2.5 0 1 1 4.3 1.7c-1 .9-1.9 1.3-1.9 3M12 17h.01"/>',
    "bookmark-check": '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z"/><path d="m8 11 2 2 4-4"/>',
    "book-marked": '<path d="M2 4.5A2.5 2.5 0 0 1 4.5 2H11v18H4.5A2.5 2.5 0 0 0 2 22Z"/><path d="M22 4.5A2.5 2.5 0 0 0 19.5 2H13v18h6.5a2.5 2.5 0 0 1 2.5 2ZM16 5l1.5 1L19 5v4l-1.5-1L16 9Z"/>',
    newspaper: '<path d="M4 4h15a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1Z"/><path d="M7 8h9M7 12h9M7 16h5M16 16h1"/>',
    "scroll-text": '<path d="M8 4h11v16H7a3 3 0 0 1-3-3V6a2 2 0 0 1 2-2h2v14"/><path d="M11 8h5M11 12h5M11 16h3"/>',
    "notebook-tabs": '<path d="M5 3h13a2 2 0 0 1 2 2v16H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z"/><path d="M7 7h8M7 11h8M7 15h5M17 3v5h3"/>',
    text: '<path d="M4 5h16M12 5v15M8 20h8M7 9h10M7 13h10"/>',
    "graduation-cap": '<path d="m2 10 10-5 10 5-10 5L2 10Z"/><path d="M6 12v5c3 2 9 2 12 0v-5M22 10v6"/>',
    palette: '<circle cx="12" cy="12" r="9"/><circle cx="8" cy="10" r="1"/><circle cx="12" cy="7" r="1"/><circle cx="16" cy="9" r="1"/><path d="M17 16c0 1.1-.9 2-2 2h-1a2 2 0 0 1-2-2 2 2 0 0 0-2-2H8"/>',
    sparkles: '<path d="m12 3 1.2 4.8L18 9l-4.8 1.2L12 15l-1.2-4.8L6 9l4.8-1.2L12 3ZM19 15l.6 2.4L22 18l-2.4.6L19 21l-.6-2.4L16 18l2.4-.6L19 15Z"/>',
    flag: '<path d="M5 21V4M5 4c4-3 7 3 14 0v10c-7 3-10-3-14 0"/>',
    "sliders-horizontal": '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
    filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54Z"/>',
    search: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="m16 16 4.5 4.5"/>',
    github: '<path d="M15 22v-3.3c.03-.82-.32-1.62-.95-2.2 3.17-.35 6.5-1.56 6.5-7.05a5.5 5.5 0 0 0-1.47-3.82 5.1 5.1 0 0 0-.1-3.76s-1.2-.38-3.93 1.46a13.5 13.5 0 0 0-7.16 0C5.16 1.5 3.95 1.88 3.95 1.88a5.1 5.1 0 0 0-.1 3.76A5.5 5.5 0 0 0 2.38 9.45c0 5.48 3.32 6.7 6.48 7.06-.62.56-.96 1.36-.93 2.18V22"/><path d="M8 18.2c-3.5 1.6-3.5-1.6-4.9-2"/>',
    "globe-2": '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 0 20M12 2a15.3 15.3 0 0 0 0 20"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    download: '<path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>',
    "zoom-in": '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>',
    "zoom-out": '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3M8 11h6"/>',
    "rotate-cw": '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
    "rotate-ccw": '<path d="M3 12a9 9 0 1 0 9-9A9.75 9.75 0 0 0 5.26 5.74L3 8"/><path d="M3 3v5h5"/>',
    "fit-screen": '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/>',
    mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
    "message-circle": '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 7 3 9H3c0-2 3-2 3-9M10 21h4"/>',
    user: '<circle cx="12" cy="7" r="4"/><path d="M5.5 21a6.5 6.5 0 0 1 13 0"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    calendar: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    check: '<path d="m5 12 4.5 4.5L19 7"/>',
    "check-circle": '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/>',
    "x-circle": '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    "alert-triangle": '<path d="m21.73 18-8-14a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
    "shield-check": '<path d="M20 13c0 5-3.5 7.5-8 9-4.5-1.5-8-4-8-9V5l8-3 8 3v8Z"/><path d="m9 12 2 2 4-4"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    star: '<path d="m12 3 2.78 5.63 6.22.9-4.5 4.38 1.06 6.2L12 17.18l-5.56 2.93 1.06-6.2L3 9.53l6.22-.9Z"/>',
    heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78Z"/>',
    tag: '<path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L3.42 13.41A2 2 0 0 1 2.83 12V5a2 2 0 0 1 2-2h7a2 2 0 0 1 1.41.59l7.35 7.35a2 2 0 0 1 0 2.83Z"/><path d="M7 7h.01"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.83 0L6 21"/>',
    upload: '<path d="M12 3v12M7 8l5-5 5 5M4 21h16"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    sun: '<circle cx="12" cy="12" r="3.5"/><path d="M12 2.5v2M12 19.5v2M4.58 4.58 6 6M18 18l1.42 1.42M2.5 12h2M19.5 12h2M4.58 19.42 6 18M18 6l1.42-1.42"/>',
    moon: '<path d="M20.3 15.6A8.5 8.5 0 0 1 8.4 3.7 8.5 8.5 0 1 0 20.3 15.6Z"/>',
    "chevron-down": '<path d="m7 10 5 5 5-5"/>',
    "chevron-left": '<path d="m15 18-6-6 6-6"/>',
    "chevron-right": '<path d="m9 18 6-6-6-6"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    "arrow-right": '<path d="M5 12h13M13 6l6 6-6 6"/>',
    "external-link": '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/>'
  };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
  }

  function iconSvg(name, className, colors) {
    const path = ICON_PATHS[name] || ICON_PATHS["file-text"];
    const palette = Array.isArray(colors) ? colors.filter((color) => typeof color === "string" && color.trim()) : [];
    const gradientId = palette.length > 1 ? `icon-gradient-${iconGradientSequence++}` : "";
    const gradient = gradientId
      ? `<defs><linearGradient id="${gradientId}" x1="0%" y1="0%" x2="100%" y2="100%">${palette.map((color, index) => `<stop offset="${Math.round((index / (palette.length - 1)) * 100)}%" stop-color="${escapeHtml(color)}" />`).join("")}</linearGradient></defs>`
      : "";
    const gradientAttribute = gradientId ? ` data-icon-gradient="${gradientId}"` : "";
    // 将渐变直接写入图形组，避免仅设置外层 SVG 后被继承规则覆盖。
    const iconContent = gradientId ? `<g style="stroke:url(#${gradientId})">${path}</g>` : path;
    return `<svg class="${className || "nav-icon"}" viewBox="0 0 24 24" aria-hidden="true"${gradientAttribute}>${gradient}${iconContent}</svg>`;
  }

  // 独立客户端模块（查找、收藏、阅读设置、媒体查看器）通过该全局函数复用同一套图标。
  window.iconSvg = iconSvg;

  function normalizeUrlPathname(value) {
    const raw = String(value || "/").replace(/\\/g, "/");
    const withSlash = raw.startsWith("/") ? raw : `/${raw}`;
    try {
      return new URL(withSlash, "http://localhost").pathname.replace(/%[0-9a-fA-F]{2}/g, (hex) => hex.toUpperCase());
    } catch {
      return withSlash;
    }
  }

  function normalizeBaseUrl(rawBase) {
    const trimmed = String(rawBase || "/").trim();
    if (!trimmed || trimmed === "/") return "/";
    const cleaned = `/${trimmed.replace(/^\/+|\/+$/g, "")}/`;
    if (cleaned === "//") return "/";
    const serialized = normalizeUrlPathname(cleaned);
    return serialized.endsWith("/") ? serialized : `${serialized}/`;
  }

  function encodeStaticPath(value) {
    return String(value || "").replace(/\\/g, "/").split("/").filter(Boolean).map((segment) => encodeURIComponent(segment)).join("/");
  }

  function staticBuildData() {
    // 静态页面把导航、当前文档和路由表内嵌到 HTML，浏览器无需请求动态启动接口。
    return state.staticBuild && typeof state.staticBuild === "object" ? state.staticBuild : null;
  }

  function dynamicBasePath() {
    const build = staticBuildData();
    if (build) return normalizeBaseUrl(build.base);
    const metaBase = document.head?.querySelector('meta[name="docskit-base"]')?.getAttribute("content");
    if (typeof metaBase === "string" && metaBase.trim()) return normalizeBaseUrl(metaBase);
    if (state.config?.site?.url) {
      try {
        const configured = normalizeBaseUrl(new URL(state.config.site.url).pathname || "/");
        if (configured !== "/") {
          const current = normalizeUrlPathname(window.location.pathname || "/");
          if (current === configured.slice(0, -1) || current.startsWith(configured)) return configured;
        }
      } catch { /* 无效站点地址回退根路径 */ }
    }
    return "/";
  }

  function runtimeUrl(relativePath) {
    const base = dynamicBasePath();
    return `${base}${String(relativePath || "").replace(/^\/+/, "")}`;
  }

  function staticUrl(relativePath) {
    const build = staticBuildData();
    const base = normalizeBaseUrl(build?.base);
    const encodedPath = encodeStaticPath(relativePath);
    return `${base}${encodedPath}`;
  }

  function staticDocumentDataUrl(relativePath) {
    return staticUrl(`data/documents/${relativePath}.json`);
  }

  function staticDocumentPathFromLocation() {
    const build = staticBuildData();
    if (!build || !build.routeDocuments || typeof build.routeDocuments !== "object") return "";
    const pathname = window.location.pathname || "/";
    if (Object.hasOwn(build.routeDocuments, pathname)) return String(build.routeDocuments[pathname] || "");
    const canonical = normalizeUrlPathname(pathname);
    if (Object.hasOwn(build.routeDocuments, canonical)) return String(build.routeDocuments[canonical] || "");
    for (const [routeKey, documentPath] of Object.entries(build.routeDocuments)) {
      if (normalizeUrlPathname(routeKey) === canonical) return String(documentPath || "");
    }
    return "";
  }

  function docUrl(relativePath, hashValue) {
    const hash = String(hashValue || "");
    const build = staticBuildData();
    const staticPath = build?.documentUrls?.[relativePath];
    const target = staticPath ? normalizeUrlPathname(staticPath) : staticUrl(`${String(relativePath || "").replace(/\.(?:md|markdown)$/i, "")}.html`);
    const suffix = hash ? (hash.startsWith("#") ? hash : `#${hash}`) : "";
    return build ? `${target}${suffix}` : `${runtimeUrl("")}?doc=${encodeURIComponent(relativePath)}${suffix}`;
  }

  function syncThemeButton(button = $('[data-action="toggle-theme"]')) {
    if (!button) return;
    const dark = body.dataset.theme === "dark";
    const label = dark ? "切换到浅色主题" : "切换到深色主题";
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(dark));
    button.title = label;
  }

  function setTheme(theme, explicit = true) {
    body.dataset.theme = theme;
    syncThemeButton();
    window.DocsKitApi?.updateTheme?.(theme);
    if (explicit) {
      // 即使存储失败，当前页面也应尊重用户刚刚选择的主题。
      explicitTheme = theme;
      try { window.localStorage.setItem(THEME_STORAGE_KEY, theme); } catch (error) { /* 存储不可用时仅更新当前页面。 */ }
    }
  }

  function getTheme() {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      explicitTheme = saved === "light" || saved === "dark" ? saved : "";
    } catch (error) { /* 存储不可用时保持系统默认。 */ }
    return explicitTheme || (systemThemeQuery?.matches ? "dark" : "light");
  }

  function initializeTheme() {
    try { systemThemeQuery = window.matchMedia?.("(prefers-color-scheme: dark)") || null; } catch (error) { /* 媒体查询不可用时使用浅色默认。 */ }
    setTheme(getTheme(), false);
    const followSystem = (event) => {
      // 自动主题不写入偏好，避免初始化后失去系统跟随能力。
      if (!explicitTheme) setTheme(event.matches ? "dark" : "light", false);
    };
    if (typeof systemThemeQuery?.addEventListener === "function") systemThemeQuery.addEventListener("change", followSystem);
    else systemThemeQuery?.addListener?.(followSystem);
  }

  // 阅读设置需要切换主题模式，暴露最小接口而不复制主题逻辑。
  window.DocsKitTheme = {
    set(theme) { setTheme(theme === "dark" ? "dark" : "light", true); },
    followSystem() {
      explicitTheme = "";
      try { window.localStorage.removeItem(THEME_STORAGE_KEY); } catch { /* 忽略存储异常 */ }
      setTheme(systemThemeQuery?.matches ? "dark" : "light", false);
    },
    mode() { return explicitTheme || "system"; },
    current() { return body.dataset.theme; }
  };

  function showToast(message, type) {
    const toast = document.createElement("div");
    toast.className = `toast${type === "error" ? " toast--error" : ""}`;
    toast.innerHTML = iconSvg(type === "error" ? "settings" : "check", "toast__icon");
    const text = document.createElement("span");
    text.textContent = message;
    toast.appendChild(text);
    toastRegion.appendChild(toast);
    window.setTimeout(() => toast.remove(), 2800);
  }

  function fallbackCopyText(text) {
    const activeElement = document.activeElement;
    const activeSelection = activeElement && typeof activeElement.selectionStart === "number"
      ? {
          start: activeElement.selectionStart,
          end: activeElement.selectionEnd,
          direction: activeElement.selectionDirection
        }
      : null;
    const pageSelection = typeof window.getSelection === "function" ? window.getSelection() : null;
    const selectedRanges = [];
    if (pageSelection) {
      for (let index = 0; index < pageSelection.rangeCount; index += 1) selectedRanges.push(pageSelection.getRangeAt(index).cloneRange());
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.readOnly = true;
    textarea.dataset.copyFallback = "";
    textarea.setAttribute("aria-hidden", "true");
    textarea.style.position = "fixed";
    textarea.style.inset = "0 auto auto -9999px";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);

    let copied = false;
    try {
      textarea.focus({ preventScroll: true });
      textarea.select();
      copied = typeof document.execCommand === "function" && document.execCommand("copy") === true;
    } catch (error) {
      copied = false;
    } finally {
      textarea.remove();
      if (activeElement && document.contains(activeElement) && typeof activeElement.focus === "function") {
        try { activeElement.focus({ preventScroll: true }); } catch (error) { activeElement.focus(); }
        if (activeSelection && typeof activeElement.setSelectionRange === "function") {
          activeElement.setSelectionRange(activeSelection.start, activeSelection.end, activeSelection.direction || "none");
        }
      }
      if (pageSelection && selectedRanges.length) {
        pageSelection.removeAllRanges();
        selectedRanges.forEach((range) => pageSelection.addRange(range));
      }
    }
    return copied;
  }

  async function copyTextToClipboard(text) {
    const clipboard = window.navigator && window.navigator.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") {
      try {
        await clipboard.writeText(text);
        return;
      } catch (error) {
        // 权限受限时继续尝试兼容复制，兼顾 HTTP 和内嵌浏览器环境。
      }
    }
    if (!fallbackCopyText(text)) throw new Error("clipboard unavailable");
  }

  async function requestJson(endpoint, options = {}) {
    const response = await fetch(endpoint, { headers: { Accept: "application/json" }, ...options });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload.error || `请求失败 (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  function brandParts(brand) {
    if (brand && typeof brand === "object") return { name: brand.name || "docs", accent: brand.accent || "kit" };
    const value = String(brand || "docs");
    return { name: value, accent: "" };
  }

  function imageConfig(value) {
    if (value && typeof value === "object") return { source: String(value.src || value.url || ""), alt: String(value.alt || "") };
    return { source: String(value || ""), alt: "" };
  }

  function mediaUrl(value) {
    const source = imageConfig(value).source.trim();
    if (!source) return "";
    if (/^(https?:|data:|blob:|\/\/|\/)/i.test(source)) return source;
    if (staticBuildData()) return staticUrl(`assets/${source}`);
    return runtimeUrl(`api/asset?path=${encodeURIComponent(source)}`);
  }

  function setMeta(attribute, name, value) {
    let element = Array.from(document.head.querySelectorAll("meta")).find((item) => item.getAttribute(attribute) === name);
    if (!element) {
      element = document.createElement("meta");
      element.setAttribute(attribute, name);
      document.head.appendChild(element);
    }
    element.setAttribute("content", String(value || ""));
  }

  function renderFavicon(site) {
    const favicon = $("#site-favicon");
    if (!favicon) return;
    const configured = imageConfig(site.favicon || site.ico);
    const source = mediaUrl(configured.source);
    if (source) favicon.setAttribute("href", source);
    else favicon.removeAttribute("href");
    const pathPart = configured.source.trim().split(/[?#]/)[0].toLowerCase();
    if (configured.source) favicon.setAttribute("type", pathPart.endsWith(".ico") ? "image/x-icon" : "image/png");
    else favicon.removeAttribute("type");
  }

  function removeMeta(attribute, name) {
    Array.from(document.head.querySelectorAll("meta"))
      .filter((item) => item.getAttribute(attribute) === name)
      .forEach((item) => item.remove());
  }

  function renderSeo(documentData) {
    const site = state.config.site || {};
    const seo = site.seo && typeof site.seo === "object" ? site.seo : {};
    const brand = brandParts(site.brand);
    const siteTitle = String(seo.title || site.title || `${brand.name}${brand.accent}` || "文档站点");
    const pageTitle = documentData ? `${documentData.title} - ${siteTitle}` : siteTitle;
    const description = documentData?.description || seo.description || site.description || "Markdown 文档站点";
    const keywords = Array.isArray(seo.keywords) ? seo.keywords.join(", ") : seo.keywords || "";
    const canonicalUrl = canonicalPageUrl(documentData);
    let image = mediaUrl(seo.image || seo.ogImage || site.logo);
    if (site.url && image && !/^(?:data:|blob:)/i.test(image)) image = new URL(image, site.url).href;
    document.title = pageTitle;
    setMeta("name", "description", description);
    setMeta("name", "keywords", keywords);
    setMeta("name", "author", seo.author || "");
    setMeta("name", "robots", seo.robots || "index,follow");
    if (seo.themeColor) setMeta("name", "theme-color", seo.themeColor);
    else removeMeta("name", "theme-color");
    setMeta("property", "og:title", pageTitle);
    setMeta("property", "og:description", description);
    setMeta("property", "og:type", documentData ? "article" : "website");
    setMeta("property", "og:url", canonicalUrl);
    setMeta("property", "og:image", image);
    setMeta("name", "twitter:card", image ? "summary_large_image" : "summary");
    setMeta("name", "twitter:title", pageTitle);
    setMeta("name", "twitter:description", description);
    setMeta("name", "twitter:image", image);
    let canonical = document.head.querySelector("link[rel=\"canonical\"]");
    if (!canonical) {
      canonical = document.createElement("link");
      canonical.rel = "canonical";
      document.head.appendChild(canonical);
    }
    canonical.href = canonicalUrl;
  }

  function canonicalPageUrl(documentData) {
    const site = state.config.site || {};
    if (site.url) {
      const base = new URL(`${site.url.replace(/\/+$/, "")}/`);
      if (staticBuildData()) return new URL(documentData ? docUrl(documentData.path) : staticUrl(""), base).href;
      if (documentData) base.searchParams.set("doc", documentData.path);
      return base.href;
    }
    if (site.seo?.canonical) return site.seo.canonical;
    const location = new URL(window.location.href);
    location.hash = "";
    return location.href;
  }

  function renderHealth(health) {
    const status = $("#site-status");
    const degraded = [health?.index?.status, health?.configuration?.status, health?.publish?.status].includes("degraded");
    status.hidden = !degraded;
    status.textContent = degraded ? "内容更新暂时延迟，当前展示最近可用内容。稍后刷新可获取最新版本。" : "";
  }

  function syncSiteScope() {
    let scope = "/";
    const staticBase = staticBuildData()?.base;
    if (typeof staticBase === "string" && staticBase.trim()) {
      scope = normalizeBaseUrl(staticBase);
    } else if (state.config?.site?.url) {
      try { scope = normalizeBaseUrl(new URL(state.config.site.url).pathname || "/"); } catch { scope = "/"; }
    } else {
      scope = dynamicBasePath();
    }
    window.DocsKitSiteScope = scope;
    window.DocsKitAnnotation?.setSiteScope?.(scope);
    window.DocsKitLibrary?.setSiteScope?.(scope);
  }

  function appendFooterItem(container, value, fallbackLabel) {
    const item = value && typeof value === "object" ? value : { label: value };
    const label = String(item.label || item.text || fallbackLabel || "").trim();
    if (!label) return false;
    const element = item.href ? document.createElement("a") : document.createElement("span");
    element.textContent = label;
    if (item.href) {
      element.href = item.href;
      if (item.external || /^https?:\/\//i.test(item.href)) { element.target = "_blank"; element.rel = "noreferrer"; }
    }
    container.appendChild(element);
    return true;
  }

  function renderSiteFooter() {
    const footer = $("#doc-footer");
    const site = state.config.site || {};
    const configured = site.footer && typeof site.footer === "object" ? site.footer : {};
    const footerConfig = {
      ...configured,
      copyright: configured.copyright || site.copyright,
      icp: configured.icp || site.icp,
      beian: configured.beian || site.beian
    };
    footer.innerHTML = "";
    footer.hidden = true;
    const values = [
      { value: footerConfig.copyright, label: "" },
      { value: footerConfig.icp, label: "" },
      { value: footerConfig.beian, label: "" },
      ...(Array.isArray(footerConfig.links) ? footerConfig.links.map((value) => ({ value, label: "" })) : [])
    ];
    values.forEach(({ value, label }) => {
      if (!appendFooterItem(footer, value, label)) return;
      const items = Array.from(footer.children);
      if (items.length > 1) {
        const separator = document.createElement("span");
        separator.className = "footer-separator";
        separator.setAttribute("aria-hidden", "true");
        footer.insertBefore(separator, items[items.length - 1]);
      }
    });
    footer.hidden = footer.children.length === 0;
  }

  // 应用主题色 CSS 变量
  function applyThemeColor(themeColor) {
    if (!themeColor) return;
    const style = document.getElementById("theme-color-vars");
    if (style) {
      // 服务端已注入，跳过
      return;
    }
    // 客户端动态应用主题色
    const rgb = hexToRgb(themeColor);
    if (!rgb) return;
    const accent = themeColor;
    const darkRgb = mixColors(rgb, { r: 0, g: 0, b: 0 }, 0.8);
    const accentDark = rgbToHex(darkRgb.r, darkRgb.g, darkRgb.b);
    const softRgb = mixColors({ r: 255, g: 255, b: 255 }, rgb, 0.9);
    const accentSoft = rgbToHex(softRgb.r, softRgb.g, softRgb.b);
    const paleRgb = mixColors({ r: 255, g: 255, b: 255 }, rgb, 0.95);
    const accentPale = rgbToHex(paleRgb.r, paleRgb.g, paleRgb.b);
    
    const styleEl = document.createElement("style");
    styleEl.id = "theme-color-vars";
    styleEl.textContent = `:root { --accent: ${accent}; --accent-dark: ${accentDark}; --accent-soft: ${accentSoft}; --accent-pale: ${accentPale}; }`;
    document.head.appendChild(styleEl);
  }

  // 辅助函数：hex 转 RGB
  function hexToRgb(hex) {
    let color = String(hex || "").replace(/^#/, "");
    if (color.length === 3) color = color[0] + color[0] + color[1] + color[1] + color[2] + color[2];
    if (color.length !== 6) return null;
    return {
      r: parseInt(color.slice(0, 2), 16),
      g: parseInt(color.slice(2, 4), 16),
      b: parseInt(color.slice(4, 6), 16)
    };
  }

  // 辅助函数：RGB 转 hex
  function rgbToHex(r, g, b) {
    const toHex = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  // 辅助函数：混合颜色
  function mixColors(color1, color2, weight) {
    const w = Math.max(0, Math.min(1, weight));
    return {
      r: color1.r * w + color2.r * (1 - w),
      g: color1.g * w + color2.g * (1 - w),
      b: color1.b * w + color2.b * (1 - w)
    };
  }

  function renderBrand() {
    const site = state.config.site || {};
    const brand = brandParts(site.brand);
    const brandName = $(".brand-name");
    const brandMark = $(".brand-mark");
    const brandLogo = $("#brand-logo");
    $(".brand").href = staticBuildData() ? staticUrl("") : runtimeUrl("");
    brandName.innerHTML = `${escapeHtml(brand.name)}${brand.accent ? `<span>${escapeHtml(brand.accent)}</span>` : ""}`;
    $("#brand-context").textContent = site.context || "文档";
    const logo = imageConfig(site.logo);
    brandLogo.innerHTML = "";
    if (logo.source) {
      const image = document.createElement("img");
      image.src = mediaUrl(logo.source);
      image.alt = logo.alt || site.title || brand.name;
      brandLogo.appendChild(image);
      brandLogo.hidden = false;
      brandMark.hidden = true;
      brandName.hidden = true;
    } else {
      brandLogo.hidden = true;
      brandMark.hidden = false;
      brandName.hidden = false;
    }
    renderFavicon(site);
    renderSeo();
  }

  function appendTopbarLink(container, link) {
    if (!link || typeof link !== "object") return;
    const anchor = document.createElement("a");
    anchor.className = "topbar-link topbar-link--configured";
    anchor.textContent = String(link.label || "链接");
    const configuredPath = link.path || link.doc;
    if (configuredPath) {
      anchor.href = docUrl(configuredPath);
      anchor.dataset.docPath = configuredPath;
    } else {
      const configuredHref = link.href || "#";
      anchor.href = configuredHref;
      if (link.external || /^https?:\/\//i.test(configuredHref)) { anchor.target = "_blank"; anchor.rel = "noreferrer"; }
    }
    if (link.icon) anchor.insertAdjacentHTML("afterbegin", iconSvg(link.icon, "topbar-link__icon"));
    container.appendChild(anchor);
  }

  function githubRepository(links) {
    // 从顶部 GitHub 链接解析仓库，供设置面板检查新版本。
    for (const link of Array.isArray(links) ? links : []) {
      if (!link || typeof link.href !== "string") continue;
      try {
        const url = new URL(link.href);
        if (url.hostname.toLowerCase() !== "github.com") continue;
        const [owner, repo] = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
        if (owner && repo) return { owner, repo: repo.replace(/\.git$/i, "") };
      } catch { /* 非绝对链接不作为仓库地址 */ }
    }
    return null;
  }

  function readingOptions() {
    return {
      version: state.config?.topbar?.version || "",
      repository: githubRepository(state.config?.topbar?.links)
    };
  }

  function llmToolOptions() {
    const build = staticBuildData();
    return {
      llmsUrl: build?.llmsUrl || (build ? staticUrl("llms.txt") : (state.bootstrapUrls?.llmsUrl || runtimeUrl("llms.txt"))),
      llmsFullUrl: build?.llmsFullUrl || (build ? staticUrl("llms-full.txt") : (state.bootstrapUrls?.llmsFullUrl || runtimeUrl("llms-full.txt"))),
      skillInstallUrl: build ? staticUrl("skills/install.md") : runtimeUrl("skills/install.md"),
      skillArchiveUrl: build ? staticUrl("docskit-doc-writing.zip") : runtimeUrl("docskit-doc-writing.zip")
    };
  }

  function renderTopbar() {
    const topbar = state.config.topbar || {};
    const actions = $("#topbar-actions");
    actions.innerHTML = "";
    const links = (Array.isArray(topbar.links) ? topbar.links : []).filter((link) => link && typeof link === "object");
    links.forEach((link) => appendTopbarLink(actions, link));
    window.DocsKitLibrary?.renderTopbar?.(actions);
    if (topbar.llmTools !== false) window.DocsKitLlmTools?.renderTopbar?.(actions, llmToolOptions());
    window.DocsKitReading?.renderTopbar?.(actions, readingOptions());
    if (topbar.themeToggle !== false) {
      const theme = document.createElement("button");
      theme.className = "theme-button icon-button";
      theme.type = "button";
      theme.dataset.action = "toggle-theme";
      syncThemeButton(theme);
      theme.innerHTML = `${iconSvg("sun", "theme-icon theme-icon--light")}${iconSvg("moon", "theme-icon theme-icon--dark")}`;
      actions.appendChild(theme);
    }
    if (topbar.search !== false) {
      const search = document.createElement("button");
      search.className = "search-trigger";
      search.type = "button";
      search.dataset.action = "open-search";
      search.setAttribute("aria-label", "搜索文档");
      search.innerHTML = `${iconSvg("search", "search-trigger__icon")}<span>搜索</span><kbd>⌘ K</kbd>`;
      actions.appendChild(search);
    }
    const menu = document.createElement("button");
    menu.className = "mobile-topbar-trigger icon-button";
    menu.type = "button";
    menu.dataset.action = "toggle-topbar-menu";
    menu.setAttribute("aria-label", "网站链接");
    menu.setAttribute("aria-controls", "mobile-topbar-links");
    menu.setAttribute("aria-expanded", "false");
    menu.innerHTML = iconSvg("list", "topbar-menu-icon");
    actions.appendChild(menu);
    navigation.renderTopbarMenu(links, appendTopbarLink);
  }

  // 文档中的图标标记复用导航图标注册表，避免维护第二份 SVG 路径。
  function renderMarkdownIcons(container) {
    const config = state.config.sidebar || {};
    const colors = config.iconColor ? [config.iconColor] : config.iconPalette;
    container.querySelectorAll("[data-icon-name]").forEach((element) => {
      const name = element.dataset.iconName || "file-text";
      element.innerHTML = iconSvg(name, "markdown-icon__svg", colors);
      element.title = name;
    });
  }

  function loadMermaid() {
    if (window.mermaid) return Promise.resolve(window.mermaid);
    if (state.mermaidPromise) return state.mermaidPromise;
    state.mermaidPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = staticBuildData() ? staticUrl("vendor/mermaid.min.js") : runtimeUrl("vendor/mermaid.min.js");
      script.onload = () => window.mermaid ? resolve(window.mermaid) : reject(new Error("Mermaid 加载失败"));
      script.onerror = () => reject(new Error("Mermaid 加载失败"));
      document.head.appendChild(script);
    }).catch((error) => {
      state.mermaidPromise = null;
      throw error;
    });
    return state.mermaidPromise;
  }

  function renderMermaid(container) {
    const sourceNodes = Array.from(container.querySelectorAll("[data-mermaid-source]"));
    if (!sourceNodes.length) return;
    const diagrams = sourceNodes.map((node) => node.closest(".markdown-diagram")).filter(Boolean);
    // Mermaid 依赖可见布局测量文本；渲染期间保留布局，只隐藏视觉内容。
    diagrams.forEach((diagram) => diagram.classList.add("is-rendering"));
    loadMermaid().then((mermaid) => {
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true });
      sourceNodes.forEach((node) => node.classList.add("mermaid"));
      return mermaid.run({ nodes: sourceNodes });
    }).then(() => {
      diagrams.forEach((diagram) => {
        diagram.classList.remove("is-rendering");
        diagram.classList.add("is-rendered");
      });
    }).catch(() => {
      diagrams.forEach((diagram) => {
        diagram.classList.remove("is-rendering");
        diagram.classList.add("is-render-error");
      });
    });
  }

  // 懒高亮：加载 highlight.js 并对超过 100 行的代码块进行客户端语法高亮。
  function loadHighlightJs() {
    if (window.hljs) return Promise.resolve(window.hljs);
    if (state.hljsPromise) return state.hljsPromise;
    state.hljsPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = staticBuildData() ? staticUrl("vendor/highlight.min.js") : runtimeUrl("vendor/highlight.min.js");
      script.onload = () => window.hljs ? resolve(window.hljs) : reject(new Error("highlight.js 加载失败"));
      script.onerror = () => reject(new Error("highlight.js 加载失败"));
      document.head.appendChild(script);
    }).catch((error) => {
      state.hljsPromise = null;
      throw error;
    });
    return state.hljsPromise;
  }

  // API 请求示例按需复用文档代码块的高亮加载与分行能力。
  window.DocsKitCodeBlock = { load: loadHighlightJs };

  // 与服务端和 API 请求示例共享同一套高亮分行实现。
  const wrapHighlightedCode = codeBlock.wrapHighlightedCode;

  function highlightCodeBlocks(container) {
    const lazyBlocks = Array.from(container.querySelectorAll("[data-lazy-highlight]"));
    if (!lazyBlocks.length) return;
    // 使用 requestIdleCallback 或 setTimeout 延迟执行，不阻塞首次渲染。
    const scheduleIdle = window.requestIdleCallback || ((cb) => setTimeout(cb, 16));
    scheduleIdle(() => {
      loadHighlightJs().then((hljs) => {
        lazyBlocks.forEach((block) => {
          const language = block.dataset.lazyHighlight;
          const codeEl = block.querySelector("code.markdown-code__content");
          if (!codeEl) return;
          try {
            const normalizedLang = String(language || "").toLowerCase();
            if (!["code", "plain", "text", "txt"].includes(normalizedLang) && hljs.getLanguage(normalizedLang)) {
              // 服务端行节点之间没有插入换行文本，必须按行节点重建源码，避免懒高亮把整段代码合并成一行。
              const lineNodes = Array.from(codeEl.children).filter((line) => line.classList.contains("markdown-code__line"));
              const source = lineNodes.length ? lineNodes.map((line) => line.hasAttribute("data-code-empty") ? "" : line.textContent).join("\n") : codeEl.textContent;
              const result = hljs.highlight(source, { language: normalizedLang, ignoreIllegals: true });
              // 行节点之间不插入换行文本，避免 pre 中产生额外空白行。
              codeEl.innerHTML = wrapHighlightedCode(result.value);
              codeEl.classList.add("hljs");
            }
          } catch (error) { /* 高亮失败时保留原始文本 */ }
          block.removeAttribute("data-lazy-highlight");
        });
      }).catch(() => { /* highlight.js 加载失败，保留纯文本 */ });
    });
  }

  // 导出当前文档为独立 HTML：移除交互控件，资源地址转为绝对地址。
  function exportDocumentHtml() {
    const article = $("#doc-content");
    if (!article) return;
    const clone = article.cloneNode(true);
    clone.querySelectorAll("button, .copy-button, .heading-copy, .api-reference, .document-toolbar, .page-actions, .doc-pagination").forEach((element) => element.remove());
    // 批注是读者本机笔记，导出离线 HTML 时还原为原文文本。
    clone.querySelectorAll(".annotation-highlight").forEach((mark) => {
      mark.parentNode?.replaceChild(document.createTextNode(mark.textContent || ""), mark);
    });
    // 离线 HTML 不依赖外部 KaTeX CSS：将 KaTeX 双层结构转换为单一标准 MathML 表示，避免公式重复或结构失真。
    clone.querySelectorAll(".katex-display, .katex").forEach((container) => {
      if (!clone.contains(container)) return;
      const math = container.querySelector(".katex-mathml math");
      if (!math) return;
      const mathClone = math.cloneNode(true);
      if (container.classList.contains("katex-display") || container.closest(".markdown-math--block")) {
        mathClone.setAttribute("display", "block");
      }
      container.replaceWith(mathClone);
    });
    // 代码组只保留当前可见面板，避免离线文件依赖切换脚本。
    clone.querySelectorAll('[role="tablist"]').forEach((element) => element.remove());
    clone.querySelectorAll('[role="tabpanel"][hidden]').forEach((element) => element.remove());
    clone.querySelectorAll('[role="tabpanel"]').forEach((element) => { element.hidden = false; });
    for (const element of clone.querySelectorAll("[src]")) {
      const value = element.getAttribute("src");
      if (!value || /^(?:data:|blob:|https?:)/i.test(value)) continue;
      try { element.setAttribute("src", new URL(value, window.location.href).href); } catch { /* 保留原值 */ }
    }
    for (const element of clone.querySelectorAll("a[href]")) {
      const value = element.getAttribute("href");
      if (!value || value.startsWith("#") || /^(?:mailto:|tel:|data:)/i.test(value)) continue;
      try { element.setAttribute("href", new URL(value, window.location.href).href); } catch { /* 保留原值 */ }
    }
    const titleElement = article.querySelector(".doc-header h1, .markdown-body > h1, .doc-title");
    const title = (titleElement?.textContent || state.currentDocument?.title || document.title || "文档").trim();
    const baseName = (state.currentPath || "document").split("/").pop().replace(/\.(?:md|markdown)$/i, "") || "document";
    const styles = `:root { color-scheme: light; }
* { box-sizing: border-box; }
body { max-width: 860px; margin: 40px auto; padding: 0 24px; color: #1f2937; background: #fff; font-family: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 16px; line-height: 1.75; }
h1, h2, h3, h4, h5, h6 { color: #111827; line-height: 1.3; }
h1 { margin: 0 0 16px; font-size: 32px; }
h2 { margin: 40px 0 14px; font-size: 24px; }
h3 { margin: 28px 0 12px; font-size: 20px; }
p, ul, ol, blockquote { max-width: 100%; }
.task-list-item { padding-left: 0; list-style: none; }
.task-item { display: flex; align-items: flex-start; gap: 8px; }
.task-item > input[type="checkbox"] { flex: 0 0 auto; margin-top: .4em; }
a { color: #2563eb; }
.doc-header { margin-bottom: 24px; padding-bottom: 20px; border-bottom: 1px solid #e5e7eb; }
.section-kicker, .doc-meta { color: #6b7280; font-size: 12px; }
.doc-meta { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.code-block { margin: 18px 0; overflow: hidden; color: #e5e7eb; background: #0f172a; border: 1px solid #263449; border-radius: 8px; }
.code-header { display: flex; justify-content: space-between; padding: 10px 14px; color: #9fb0c8; font: 12px ui-monospace, Consolas, monospace; background: #111c2e; border-bottom: 1px solid #263449; }
.markdown-code__pre { margin: 0; padding: 16px; overflow-x: auto; }
.markdown-code__content { color: #e5e7eb; font: 13px/1.6 ui-monospace, Consolas, monospace; white-space: pre; }
.markdown-code__line { display: block; min-width: max-content; }
.markdown-code__pre--line-numbers { counter-reset: markdown-line; }
.markdown-code__pre--line-numbers .markdown-code__line::before { display: inline-block; min-width: 2.5em; padding-right: 12px; margin-right: 12px; color: #6b7c93; text-align: right; border-right: 1px solid #263449; content: counter(markdown-line); counter-increment: markdown-line; user-select: none; }
.hljs-keyword, .hljs-literal, .hljs-meta { color: #f6b26b; }
.hljs-string, .hljs-regexp { color: #9fe3a8; }
.hljs-number { color: #8fd3ff; }
.hljs-comment { color: #8ca69b; font-style: italic; }
.hljs-title, .hljs-built_in { color: #d7b6ff; }
table { width: 100%; border-collapse: collapse; margin: 18px 0; font-size: 14px; }
th, td { padding: 8px 10px; text-align: left; border: 1px solid #e5e7eb; }
img, video { max-width: 100%; height: auto; border-radius: 6px; }
blockquote { margin: 18px 0; padding: 10px 16px; color: #374151; background: #f8fafc; border-left: 3px solid #93c5fd; }
code { padding: 2px 5px; color: #1d4ed8; font-family: ui-monospace, Consolas, monospace; font-size: .9em; background: #f3f4f6; border-radius: 4px; }
pre code { padding: 0; color: inherit; font: inherit; background: transparent; }
.markdown-math--inline { display: inline; }
.markdown-math--block { display: block; margin: 18px 0; padding: 12px 16px; overflow-x: auto; text-align: center; }
.code-block .markdown-math--block { margin: 0; padding: 18px; color: #e5e7eb; background: #0f172a; }
math { font-family: "Cambria Math", "STIX Two Math", "Latin Modern Math", serif; font-size: 1.05em; }
math[display="block"] { display: block; margin: 0 auto; }
.copy-button { display: none; }`;
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>${styles}</style>
</head>
<body>${clone.innerHTML}</body>
</html>`;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${baseName}.html`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderDocument(documentData, scrollPosition) {
    window.DocsKitApi?.unmount();
    window.DocsKitViewer?.close?.();
    window.DocsKitFind?.close?.();
    window.DocsKitAnnotation?.teardown?.();
    state.failedDocument = null;
    state.currentDocument = documentData;
    renderBreadcrumb(documentData);
    const article = $("#doc-content");
    article.setAttribute("aria-busy", "false");
    const documentView = window.DocsKitDocument || (typeof require === "function" ? require("./document-view.js") : null);
    article.innerHTML = documentView.renderDocumentSection(documentData);
    renderMarkdownIcons(article);
    renderMermaid(article);
    highlightCodeBlocks(article);
    window.DocsKitViewer?.enhance?.(article);
    window.DocsKitAnnotation?.enhance?.(article, documentData.path);
    navigation.renderReadingTools(documentData);
    window.DocsKitAnnotation?.renderActions?.($("#page-actions"), documentData.path);
    window.DocsKitLibrary?.recordVisit?.({ path: documentData.path, title: documentData.title });
    // 仅播报切换结果，避免 aria-live 容器把整篇正文重复读给屏幕阅读器。
    const docStatus = $("#doc-status");
    if (docStatus) docStatus.textContent = `已加载《${documentData.title}》`;
    renderToc(documentData.headings);
    setActiveNav(documentData.path);
    observeHeadings();
    renderSeo(documentData);
    if (documentData.apiReference && window.DocsKitApi) {
      const apiContainer = document.createElement("section");
      apiContainer.className = "api-reference";
      // API 组件统一通过受控生命周期挂载，切换文档时释放请求与视图。
      apiContainer.id = "docskit-api-reference";
      article.querySelector("#doc-page").appendChild(apiContainer);
      mountApiReference(apiContainer, documentData.apiReference);
    }
    navigation.restoreReadingPosition(scrollPosition, window.location.hash);
  }

  function mountApiReference(container, reference) {
    Promise.resolve().then(() => {
      if (container.isConnected) return window.DocsKitApi.mount(container, reference, { base: staticBuildData() ? normalizeBaseUrl(staticBuildData().base) : dynamicBasePath(), theme: body.dataset.theme, proxy: state.config.api?.proxy || null, documentPath: state.currentPath });
    }).catch(() => {
      if (!container.isConnected) return;
      container.innerHTML = '<p role="status">API 参考暂时无法加载，正文仍可正常阅读。</p><button class="button button--secondary" type="button">重新加载</button>';
      container.querySelector("button").addEventListener("click", () => mountApiReference(container, reference));
    });
  }

  // 页面操作图标只属于当前文档；进入加载、空态或错误态时立即清空，避免复制到上一页内容。
  function clearPageActions() {
    const actions = $("#page-actions");
    actions.replaceChildren();
    actions.hidden = true;
  }

  function renderEmptyDocument(message) {
    window.DocsKitApi?.unmount();
    state.currentDocument = null;
    state.currentPath = "";
    $("#doc-content").innerHTML = `<section class="doc-section empty-document"><div class="empty-document__icon">${iconSvg("file-text", "empty-document__icon-svg")}</div><h1>还没有 Markdown 文档</h1><p>${escapeHtml(message)}</p><code>docs/your-file.md</code></section>`;
    $("#doc-content").setAttribute("aria-busy", "false");
    $("#breadcrumb").replaceChildren();
    clearPageActions();
    renderToc([]);
    setActiveNav("");
    state.headingObserver?.disconnect();
    if (state.config) renderSeo();
  }

  function renderDocumentError(error, request) {
    window.DocsKitApi?.unmount();
    state.failedDocument = request;
    state.headingObserver?.disconnect();
    renderToc([]);
    setActiveNav("");
    $("#breadcrumb").replaceChildren();
    clearPageActions();
    const title = error.status === 404 ? "找不到文档" : request.bootstrap ? "文档站点暂时无法加载" : "文档暂时无法加载";
    const article = $("#doc-content");
    article.setAttribute("aria-busy", "false");
    article.innerHTML = `<section class="doc-section document-error" role="status"><h1>${title}</h1><p>${escapeHtml(error.message || "请检查网络连接后重试。")}</p><div class="document-error__actions"><button class="button button--primary" type="button" data-action="retry-document">重试</button><a class="button button--secondary" href="${escapeHtml(staticBuildData() ? staticUrl("") : runtimeUrl(""))}">返回首页</a><button class="button button--secondary" type="button" data-action="open-search">搜索文档</button></div></section>`;
    if (window.innerWidth <= 680) toggleSidebar(false);
  }

  function createAbortController() {
    return typeof window.AbortController === "function" ? new window.AbortController() : null;
  }

  async function loadDocument(pathValue, pushState, hashValue, scrollPosition) {
    if (pushState && !state.failedDocument) navigation.saveReadingPosition();
    const requestId = ++state.documentRequestId;
    if (state.documentAbortController) state.documentAbortController.abort();
    const controller = createAbortController();
    state.documentAbortController = controller;
    if (!pathValue) {
      renderEmptyDocument("把 .md 文件放入配置的文档目录，然后刷新页面。");
      state.documentAbortController = null;
      return;
    }
    window.DocsKitApi?.unmount();
    $("#doc-content").setAttribute("aria-busy", "true");
    clearPageActions();
    // 已访问过的文档直接渲染缓存，避免返回时出现加载闪烁与重复请求。
    const cachedDocument = readCachedDocument(pathValue);
    if (cachedDocument) {
      state.currentPath = cachedDocument.path;
      if (pushState) window.history.pushState({}, "", docUrl(cachedDocument.path, hashValue));
      renderDocument(cachedDocument, scrollPosition);
      if (window.innerWidth <= 680) toggleSidebar(false, false);
      if (pushState) $("#doc-content").focus({ preventScroll: true });
      state.documentAbortController = null;
      return;
    }
    $("#doc-content").innerHTML = '<div class="loading-state"><span class="loading-spinner"></span>正在加载文档...</div>';
    try {
      const endpoint = staticBuildData()
        ? staticDocumentDataUrl(pathValue)
        : runtimeUrl(`api/document?path=${encodeURIComponent(pathValue)}`);
      const documentData = await requestJson(endpoint, controller ? { signal: controller.signal } : {});
      if (requestId !== state.documentRequestId) return;
      rememberDocument(documentData);
      state.currentPath = documentData.path;
      if (pushState) window.history.pushState({}, "", docUrl(documentData.path, hashValue));
      renderDocument(documentData, scrollPosition);
      if (window.innerWidth <= 680) toggleSidebar(false, false);
      if (pushState) $("#doc-content").focus({ preventScroll: true });
    } catch (error) {
      if (requestId !== state.documentRequestId) return;
      if (error.name === "AbortError") {
        if (state.currentDocument) renderDocument(state.currentDocument);
        else renderEmptyDocument("文档加载已取消");
        return;
      }
      renderDocumentError(error, { pathValue, pushState, hashValue });
      showToast(error.message || "文档加载失败", "error");
    } finally {
      if (state.documentAbortController === controller) state.documentAbortController = null;
    }
  }

  document.addEventListener("click", (event) => {
    const actionElement = event.target.closest("[data-action]");
    if (actionElement) {
      const action = actionElement.dataset.action;
      if (action === "toggle-sidebar") toggleSidebar();
      if (action === "close-sidebar") toggleSidebar(false);
      if (action === "open-search") openSearch();
      if (action === "close-search") closeSearch();
      if (action === "toggle-theme") setTheme(body.dataset.theme === "dark" ? "light" : "dark");
      if (action === "toggle-topbar-menu") navigation.toggleTopbarMenu();
      if (action === "retry-document" && state.failedDocument) {
        const failed = state.failedDocument;
        if (failed.bootstrap) window.location.reload();
        else loadDocument(failed.pathValue, failed.pushState, failed.hashValue);
      }
      if (action === "retry-bootstrap" && state.degradedBootstrap) {
        void retryStaticBootstrap();
      }
    }

    const documentLink = event.target.closest("[data-doc-path]");
    if (documentLink && !event.defaultPrevented && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && !documentLink.hasAttribute("download") && (!documentLink.target || documentLink.target === "_self")) {
      event.preventDefault();
      let hash = "";
      try { hash = new URL(documentLink.getAttribute("href") || "", window.location.href).hash; } catch (error) { /* 使用无锚点导航 */ }
      loadDocument(documentLink.dataset.docPath, true, hash);
      if (searchModal.classList.contains("is-open")) closeSearch();
    }

    const groupHeading = event.target.closest(".side-nav__heading");
    if (groupHeading) {
      const expanded = groupHeading.getAttribute("aria-expanded") === "true";
      const group = groupHeading.closest(".side-nav__group");
      if (group) {
        if (!expanded && state.config.sidebar?.expandMode === "accordion") collapseSiblingGroups(group);
        setGroupExpanded(group, !expanded);
      }
    }

    const printButton = event.target.closest('[data-action="print-document"]');
    if (printButton) {
      event.preventDefault();
      window.print();
    }

    const exportButton = event.target.closest('[data-action="export-html"]');
    if (exportButton) {
      event.preventDefault();
      exportDocumentHtml();
    }

    const copyButton = event.target.closest(".copy-button");
    if (copyButton) {
      const copyText = copyButton.dataset.copy || "";
      copyTextToClipboard(copyText).then(() => {
        copyButton.classList.add("is-copied");
        const label = copyButton.querySelector("span");
        if (label) label.textContent = "已复制";
        window.setTimeout(() => { copyButton.classList.remove("is-copied"); if (label) label.textContent = "复制"; }, 1800);
      }).catch(() => showToast("复制失败，请手动选择代码", "error"));
    }
  });

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openSearch(); }
    if (event.key === "Escape") closeSearch();
    navigation.handleKeydown(event);
    if (event.key === "Tab" && searchModal.classList.contains("is-open")) {
      const focusable = [searchInput, ...Array.from(searchModal.querySelectorAll("button:not([disabled])"))].filter((element) => !element.hidden);
      if (!focusable.length) return;
      const currentIndex = focusable.indexOf(document.activeElement);
      const nextIndex = (currentIndex + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length;
      event.preventDefault();
      focusable[nextIndex].focus();
    }
  });

  window.addEventListener("popstate", (event) => {
    const pathValue = new URLSearchParams(window.location.search).get("doc") || (staticBuildData() ? staticDocumentPathFromLocation() : state.defaultPath);
    if (pathValue === state.currentPath && !state.failedDocument) {
      // 即使目标路径与当前记录路径相同，也必须撤销尚未完成的跨文档跳转并恢复目标文档。
      const pendingNavigation = Boolean(state.documentAbortController) || $("#doc-content")?.getAttribute("aria-busy") === "true";
      if (pendingNavigation) {
        state.documentRequestId += 1;
        if (state.documentAbortController) {
          state.documentAbortController.abort();
          state.documentAbortController = null;
        }
        if (state.currentDocument && state.currentDocument.path === pathValue) {
          renderDocument(state.currentDocument, event.state?.docskitScroll);
          return;
        }
        loadDocument(pathValue, false, window.location.hash, event.state?.docskitScroll);
        return;
      }
      navigation.restoreReadingPosition(event.state?.docskitScroll, window.location.hash);
    } else {
      loadDocument(pathValue, false, window.location.hash, event.state?.docskitScroll);
    }
  });

  // 收藏/最近浏览等模块通过该入口复用站内导航。
  window.DocsKitNavigate = (path, hash = "") => loadDocument(path, true, hash);

  function expectedStaticOutputPath(documentPath) {
    const normalized = String(documentPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
    const withoutExtension = normalized.replace(/\.(?:md|markdown)$/i, "");
    const candidate = `${withoutExtension}.html`;
    return candidate.toLowerCase() === "index.html" ? `${normalized}.html` : candidate;
  }

  function hasValidEmbeddedStaticDocument(payload) {
    const doc = payload?.currentDocument;
    if (!doc || typeof doc !== "object" || typeof doc.path !== "string" || !doc.path.trim() || typeof doc.html !== "string") {
      return false;
    }
    const normalizedBase = normalizeBaseUrl(staticBuildData()?.base || "/");
    const currentPathname = normalizeUrlPathname(window.location.pathname || "/");
    if (!currentPathname.startsWith(normalizedBase)) return false;
    const encodedRelative = currentPathname.slice(normalizedBase.length);
    let relative = encodedRelative;
    try { relative = decodeURIComponent(encodedRelative); } catch { /* 保留原始路径 */ }
    if (relative === "" || relative === "index.html") {
      const expectedHome = payload.defaultPath || payload.currentPath || doc.path;
      return doc.path === expectedHome;
    }
    return relative.toLowerCase() === expectedStaticOutputPath(doc.path).toLowerCase();
  }

  function renderDegradedBootstrapNotice() {
    const status = $("#site-status");
    if (!status) return;
    status.hidden = false;
    status.replaceChildren();
    const message = document.createElement("span");
    message.textContent = "共享导航数据暂时无法加载，当前正文仍可阅读；侧边栏导航、全站搜索与站点配置暂不可用。 ";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "button button--secondary";
    retry.dataset.action = "retry-bootstrap";
    retry.textContent = "重试加载导航";
    status.append(message, retry);
  }

  async function applyBootstrapPayload(payload, { skipCurrentRender = false } = {}) {
    state.config = payload.config || {};
    state.bootstrapUrls = { llmsUrl: payload.llmsUrl || "", llmsFullUrl: payload.llmsFullUrl || "" };
    state.tree = payload.tree || [];
    state.documents = payload.documents || [];
    state.defaultPath = payload.defaultPath || "";
    syncSiteScope();
    renderHealth(payload.health);
    applyThemeColor(state.config.site?.themeColor);
    renderBrand();
    renderTopbar();
    renderSidebar();
    renderSiteFooter();
    if (skipCurrentRender && state.currentDocument) {
      setActiveNav(state.currentDocument.path);
      navigation.renderReadingTools(state.currentDocument);
      window.DocsKitAnnotation?.renderActions?.($("#page-actions"), state.currentDocument.path);
      renderSeo(state.currentDocument);
      return;
    }
    const requestedPath = new URLSearchParams(window.location.search).get("doc") || (staticBuildData() ? staticDocumentPathFromLocation() : state.defaultPath) || payload.currentPath || state.defaultPath;
    const currentDocument = payload.currentDocument && payload.currentDocument.path === requestedPath ? payload.currentDocument : null;
    if (currentDocument) {
      state.currentPath = currentDocument.path;
      renderDocument(currentDocument, window.history.state?.docskitScroll);
    } else if (requestedPath) {
      await loadDocument(requestedPath, false, window.location.hash, window.history.state?.docskitScroll);
    } else {
      renderEmptyDocument("把 .md 文件放入配置的文档目录，然后刷新页面。");
    }
  }

  async function retryStaticBootstrap() {
    if (!state.degradedBootstrap) return;
    const { payload } = state.degradedBootstrap;
    const bootstrapPath = state.staticBuild?.bootstrapUrl || "bootstrap.json";
    try {
      const bootstrapPayload = await requestJson(staticUrl(bootstrapPath));
      const pageBuild = state.staticBuild || {};
      state.staticBuild = { ...(bootstrapPayload.staticBuild || {}), ...pageBuild };
      state.degradedBootstrap = null;
      const merged = {
        ...bootstrapPayload,
        ...payload,
        config: payload.config || bootstrapPayload.config,
        tree: Array.isArray(payload.tree) ? payload.tree : bootstrapPayload.tree,
        documents: Array.isArray(payload.documents) ? payload.documents : bootstrapPayload.documents,
        defaultPath: payload.defaultPath || bootstrapPayload.defaultPath
      };
      await applyBootstrapPayload(merged, { skipCurrentRender: true });
    } catch (error) {
      renderDegradedBootstrapNotice();
      showToast(error.message || "共享导航数据仍无法加载", "error");
    }
  }

  (async function bootstrap() {
    initializeTheme();
    window.DocsKitReading?.init?.(readingOptions());
    try {
      let payload;
      const staticDataElement = document.getElementById("docskit-static-data");
      if (staticDataElement) {
        try {
          payload = JSON.parse(staticDataElement.textContent || "{}");
        } catch (error) {
          throw new Error("静态页面数据损坏");
        }
        state.staticBuild = payload.staticBuild || null;
        syncSiteScope();
        if (!Array.isArray(payload.tree) || !Array.isArray(payload.documents)) {
          const bootstrapPath = state.staticBuild?.bootstrapUrl || "bootstrap.json";
          try {
            const bootstrapPayload = await requestJson(staticUrl(bootstrapPath));
            const pageBuild = state.staticBuild || {};
            state.staticBuild = { ...(bootstrapPayload.staticBuild || {}), ...pageBuild };
            payload = {
              ...bootstrapPayload,
              ...payload,
              config: payload.config || bootstrapPayload.config,
              tree: Array.isArray(payload.tree) ? payload.tree : bootstrapPayload.tree,
              documents: Array.isArray(payload.documents) ? payload.documents : bootstrapPayload.documents,
              defaultPath: payload.defaultPath || bootstrapPayload.defaultPath
            };
          } catch (bootstrapError) {
            // 静态页面已经内嵌与当前地址匹配的有效正文时，保留当前页阅读能力并提示导航降级。
            if (!hasValidEmbeddedStaticDocument(payload)) throw bootstrapError;
            state.config = payload.config || {};
            state.tree = [];
            state.documents = [];
            state.defaultPath = payload.defaultPath || payload.currentDocument.path;
            state.currentPath = payload.currentDocument.path;
            state.degradedBootstrap = { payload };
            renderDegradedBootstrapNotice();
            renderDocument(payload.currentDocument, window.history.state?.docskitScroll);
            showToast(bootstrapError.message || "共享导航数据暂时无法加载", "error");
            return;
          }
        }
      } else {
        payload = await requestJson(runtimeUrl("api/bootstrap"));
      }
      await applyBootstrapPayload(payload);
    } catch (error) {
      renderDocumentError(error, { bootstrap: true });
      showToast(error.message || "无法连接文档服务", "error");
    }
  })();
})();
