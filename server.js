const http = require("node:http");
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { URL } = require("node:url");
const markdown = require("./markdown");
const { startServer: startServerRuntime } = require("./server-lifecycle");
const { createHttpError, assertNoSymlink, resolveExistingFile } = require("./server-filesystem");
const assets = require("./server-assets");
const compression = require("./server-compression");
const { createSkillArchive } = require("./skill-archive");
const { ByteBudgetCache } = require("./server-cache");
const { imageSource, seoValues, renderRobots, renderSitemap, trustedSiteOrigin, documentPageUrl, siteBasePath } = require("./server-seo");
const {
  compareNames, creationTime, assertDirectoryDepth, assertDocumentCount, scanDocuments,
  scanFilesystemSignature, createDocumentIndexState, createDocumentIndexStore, preferredDocument
} = require("./server-index");
const { searchDocuments, searchDocumentsPage, warmSearchIndex, normalizeSearchText } = require("./search-core");
const { renderLlms, exportMarkdown } = require("./server-exports");
const { apiConnectSources } = require("./server-api-policy");
const { handleProxyRequest } = require("./server-proxy");
const { renderDocumentSection } = require("./document-view");

const {
  escapeHtml,
  parseValue,
  splitFrontMatter,
  stripMarkdown,
  humanizeName,
  firstHeading,
  firstParagraph,
  renderInline,
  parseMarkdown,
  renderMarkdown
} = markdown;

const serverConfig = require("./server-config");
const {
  ROOT_DIR,
  SEARCH_RESULT_LIMIT,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_MARKDOWN_BYTES,
  MAX_ASSET_BYTES,
  MAX_MEDIA_BYTES,
  MAX_DOWNLOAD_BYTES,
  INDEX_POLL_INTERVAL_MS,
  RELAXED_INDEX_POLL_INTERVAL_MS,
  MAX_DIRECTORY_DEPTH,
  MAX_DOCUMENT_COUNT,
  MAX_NAVIGATION_CHILDREN,
  MAX_NAVIGATION_NODES,
  MAX_DIRECTORY_WATCHERS,
  SEARCH_CACHE_SIZE,
  DEFAULT_RENDER_CACHE_BYTES,
  MAX_RENDER_CACHE_ENTRIES,
  SKILL_ARCHIVE_PATH,
  STATIC_RESOURCE_PATHS,
  SORT_MODE_CREATED_AT,
  SORT_MODE_LOCALE,
  ICON_STRATEGY_DEFAULT,
  ICON_STRATEGY_MODERN,
  ICON_STRATEGY_MIXED,
  DEFAULT_FILE_ICON,
  DEFAULT_FOLDER_ICON,
  MONO_FILE_ICONS,
  MONO_FOLDER_ICONS,
  COLOR_FILE_ICONS,
  COLOR_FOLDER_ICONS,
  MULTICOLOR_ICON_COLOR_COUNT,
  DEFAULT_CONFIG,
  cliArgs,
  port,
  host,
  parseArgs,
  isObject,
  normalizeRelative,
  iconValue,
  normalizeIconStrategy,
  normalizeIconPalette,
  normalizeColorValue,
  normalizeFooterLinks,
  mergeConfig,
  resolveFromRoot,
  pathSetting,
  configFileSignature,
  readConfigFile,
  loadConfig,
  safeResolve
} = serverConfig;

// 文档渲染结果缓存，避免每次请求都重新解析和渲染 Markdown。缓存以文档路径和更新时间为 key，文件变更时自动失效。
const renderCache = new ByteBudgetCache(DEFAULT_RENDER_CACHE_BYTES, MAX_RENDER_CACHE_ENTRIES);
// 已发布站点快照缓存：在发布前统一校验导航树和首页选择，热更新失败时保留上一份可用快照并标记降级。
const publishedSiteCache = new Map();
const scopedSiteCaches = new WeakMap();
// 搜索结果按文档数组弱引用缓存，索引更新后旧数组可被垃圾回收。
const searchCache = new WeakMap();
const { getDocumentIndex, markDocumentIndexDirty, syncDirectoryWatchers, closeDocumentIndexWatchers: closeIndexWatchers } = createDocumentIndexStore({
  relaxedPollIntervalMs: RELAXED_INDEX_POLL_INTERVAL_MS,
  onInvalidate() { renderCache.clear(); }
});

function closeDocumentIndexWatchers() {
  publishedSiteCache.clear();
  closeIndexWatchers();
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

// 将十六进制颜色转为标准 6 位格式
function normalizeHex(hex) {
  let color = hex.replace(/^#/, "");
  if (color.length === 3) color = color[0] + color[0] + color[1] + color[1] + color[2] + color[2];
  return color.length === 6 ? color : null;
}

// 将 hex 转为 RGB
function hexToRgb(hex) {
  const color = normalizeHex(hex);
  if (!color) return null;
  return {
    r: parseInt(color.slice(0, 2), 16),
    g: parseInt(color.slice(2, 4), 16),
    b: parseInt(color.slice(4, 6), 16)
  };
}

// 将 RGB 转为 hex
function rgbToHex(r, g, b) {
  const toHex = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

// 混合两个颜色
function mixColors(color1, color2, weight) {
  const w = Math.max(0, Math.min(1, weight));
  return {
    r: color1.r * w + color2.r * (1 - w),
    g: color1.g * w + color2.g * (1 - w),
    b: color1.b * w + color2.b * (1 - w)
  };
}

// 根据主题色派生完整的色板
function deriveThemeColors(themeColor) {
  if (!themeColor) return null;
  const rgb = hexToRgb(themeColor);
  if (!rgb) return null;
  
  const accent = themeColor;
  // accent-dark: 加深 20%
  const darkRgb = mixColors(rgb, { r: 0, g: 0, b: 0 }, 0.8);
  const accentDark = rgbToHex(darkRgb.r, darkRgb.g, darkRgb.b);
  // accent-soft: 混合白色 90%
  const softRgb = mixColors({ r: 255, g: 255, b: 255 }, rgb, 0.9);
  const accentSoft = rgbToHex(softRgb.r, softRgb.g, softRgb.b);
  // accent-pale: 混合白色 95%
  const paleRgb = mixColors({ r: 255, g: 255, b: 255 }, rgb, 0.95);
  const accentPale = rgbToHex(paleRgb.r, paleRgb.g, paleRgb.b);
  
  return { accent, accentDark, accentSoft, accentPale };
}

function stableHash(value) {
  let hash = 2166136261;
  for (const character of String(value)) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function selectStableIcon(icons, relativePath, type, variant) {
  return icons[stableHash(`${variant}:${type}:${relativePath}`) % icons.length];
}

function findConfiguredIcon(settings, relativePath, type, frontMatterIcon) {
  const generic = isObject(settings.icons) ? settings.icons : {};
  const specificSetting = type === "directory" ? settings.folderIcons : settings.fileIcons;
  const specific = isObject(specificSetting) ? specificSetting : {};
  const noExtension = relativePath.replace(/\.(markdown|md)$/i, "");
  const candidates = [relativePath, noExtension];
  if (type === "directory") candidates.push(relativePath.replace(/\/$/, ""));
  for (const key of candidates) {
    const specificIcon = iconValue(specific[key]);
    const genericIcon = iconValue(generic[key]);
    if (specificIcon) return specificIcon;
    if (genericIcon) return genericIcon;
  }
  const frontIcon = iconValue(frontMatterIcon);
  if (frontIcon) return frontIcon;
  return "";
}

function strategyIconColors(settings, relativePath, type, depth, strategy) {
  const configuredColor = iconValue(settings.iconColor);
  if (configuredColor) return [configuredColor];
  if (depth !== 0 || strategy === ICON_STRATEGY_DEFAULT) return [];
  const palette = normalizeIconPalette(settings.iconPalette);
  const start = stableHash(`colors:${strategy}:${type}:${relativePath}`) % palette.length;
  const count = Math.min(MULTICOLOR_ICON_COLOR_COUNT, palette.length);
  return Array.from({ length: count }, (_, index) => palette[(start + index) % palette.length]);
}

function resolveIcon(sidebar, relativePath, type, frontMatterIcon, depth) {
  const settings = isObject(sidebar) ? sidebar : {};
  const strategy = normalizeIconStrategy(settings.iconStrategy);
  const configured = findConfiguredIcon(settings, relativePath, type, frontMatterIcon);
  const globalColor = iconValue(settings.iconColor);
  if (configured) {
    const colors = globalColor ? [globalColor] : strategyIconColors(settings, relativePath, type, depth, strategy);
    return { name: configured, color: colors[0] || "", colors };
  }

  const configuredDefault = iconValue(type === "directory" ? settings.defaultFolderIcon : settings.defaultFileIcon);
  if (configuredDefault) {
    const colors = globalColor ? [globalColor] : strategyIconColors(settings, relativePath, type, depth, strategy);
    return { name: configuredDefault, color: colors[0] || "", colors };
  }

  const isTopLevel = depth === 0;
  if (strategy === ICON_STRATEGY_MODERN) {
    const icons = isTopLevel
      ? (type === "directory" ? COLOR_FOLDER_ICONS : COLOR_FILE_ICONS)
      : (type === "directory" ? MONO_FOLDER_ICONS : MONO_FILE_ICONS);
    const colors = strategyIconColors(settings, relativePath, type, depth, strategy);
    return {
      name: selectStableIcon(icons, relativePath, type, `strategy:${strategy}`),
      color: colors[0] || "",
      colors
    };
  }
  if (strategy === ICON_STRATEGY_MIXED) {
    if (isTopLevel && type === "directory") {
      const colors = strategyIconColors(settings, relativePath, type, depth, strategy);
      return { name: DEFAULT_FOLDER_ICON, color: colors[0] || "", colors };
    }
    if (!isTopLevel && type === "directory") return { name: DEFAULT_FOLDER_ICON, color: globalColor, colors: globalColor ? [globalColor] : [] };
    const icons = isTopLevel ? COLOR_FILE_ICONS : MONO_FILE_ICONS;
    const colors = strategyIconColors(settings, relativePath, type, depth, strategy);
    return {
      name: selectStableIcon(icons, relativePath, type, `strategy:${strategy}`),
      color: colors[0] || "",
      colors
    };
  }

  return {
    name: type === "directory" ? DEFAULT_FOLDER_ICON : DEFAULT_FILE_ICON,
    color: globalColor,
    colors: globalColor ? [globalColor] : []
  };
}

function sortNodes(nodes, sortMode) {
  return nodes.sort((left, right) => {
    if (left.order !== right.order) return left.order - right.order;
    if (left.type !== right.type) return left.type === "directory" ? -1 : 1;
    if (sortMode === SORT_MODE_CREATED_AT && left.createdAtMs !== right.createdAtMs) return left.createdAtMs - right.createdAtMs;
    return compareNames(left.title, right.title);
  });
}

function assertNavigationChildren(count, parentPath) {
  if (count > MAX_NAVIGATION_CHILDREN) {
    throw createHttpError(422, `目录直接子节点数量超过上限 ${MAX_NAVIGATION_CHILDREN}：${parentPath || "根目录"}`);
  }
}

function assertNavigationNodes(count) {
  if (count > MAX_NAVIGATION_NODES) throw createHttpError(422, `导航节点数量超过上限 ${MAX_NAVIGATION_NODES}`);
}

function createTree(documents, config, directoryMetadata = new Map()) {
  const root = { type: "directory", path: "", title: "", children: [] };
  const foldersByPath = new Map();
  let navigationNodes = 0;
  function appendChild(parent, node) {
    assertNavigationChildren(parent.children.length + 1, parent.path);
    parent.children.push(node);
    navigationNodes += 1;
    assertNavigationNodes(navigationNodes);
  }
  assertDocumentCount(documents.length, documents[MAX_DOCUMENT_COUNT]?.path || "未知文件");
  for (const document of documents) {
    const segments = document.path.split("/");
    assertDirectoryDepth(segments.length - 1, document.path);
    let current = root;
    let folderPath = "";
    for (let index = 0; index < segments.length - 1; index += 1) {
      folderPath = folderPath ? `${folderPath}/${segments[index]}` : segments[index];
      let folder = foldersByPath.get(folderPath);
      if (!folder) {
        const metadata = directoryMetadata.get(folderPath) || creationTime({});
        const icon = resolveIcon(config.sidebar, folderPath, "directory", "", index);
        folder = {
          type: "directory",
          path: folderPath,
          title: humanizeName(segments[index]),
          order: Number.MAX_SAFE_INTEGER,
          icon: icon.name,
          iconColor: icon.color,
          iconColors: icon.colors,
          createdAt: metadata.createdAt,
          createdAtMs: metadata.createdAtMs,
          children: []
        };
        foldersByPath.set(folderPath, folder);
        appendChild(current, folder);
      }
      current = folder;
    }
    const icon = resolveIcon(config.sidebar, document.path, "file", document.icon, segments.length - 1);
    appendChild(current, {
      type: "file",
      path: document.path,
      title: document.title,
      description: document.description,
      order: document.order,
      icon: icon.name,
      iconColor: icon.color,
      iconColors: icon.colors,
      updatedAt: document.updatedAt,
      createdAt: document.createdAt,
      createdAtMs: document.createdAtMs
    });
  }
  // 用栈迭代排序目录树，避免深层目录递归消耗调用栈。
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    sortNodes(node.children, config.sidebar.sort);
    for (const child of node.children) {
      if (child.type === "directory") pending.push(child);
    }
  }
  return root.children;
}

function encodePath(value) {
  return normalizeRelative(value).split("/").map(encodeURIComponent).join("/");
}

function documentIcon(config, document) {
  return resolveIcon(config.sidebar, document.path, "file", document.icon, document.path.split("/").length - 1);
}

function publicDocument(document, config, options = {}) {
  const icon = documentIcon(config, document);
  const basePath = options.links ? "/" : siteBasePath(config);
  renderCache.setBudget(config.limits?.renderCacheBytes || DEFAULT_RENDER_CACHE_BYTES);
  // 使用文档、渲染配置、挂载前缀和链接模式作为缓存 key，避免配置变化或静态链接复用旧 HTML。
  const cacheKey = `${document.cacheKey || `${document.path}|${document.updatedAt}`}|${basePath}|${JSON.stringify(icon)}|${JSON.stringify(config.markdown)}`;
  // 静态链接回调捕获本次构建的 base/路由表，不复用跨构建的全局缓存。
  const cached = options.links ? null : renderCache.get(cacheKey);
  if (cached) return cached;

  const renderLinks = options.links || (basePath !== "/" ? {
    document: (resolved, hash) => `${basePath}?doc=${encodeURIComponent(resolved)}${hash || ""}`,
    asset: (resolved, assetKind) => `${basePath}${assetKind === "download" ? "api/download" : "api/asset"}?path=${encodeURIComponent(resolved)}`
  } : undefined);
  const rendered = renderMarkdown(document.body, document.path, { ...config.markdown, links: renderLinks });
  const result = {
    path: document.path,
    title: document.title,
    description: document.description,
    markdown: exportMarkdown(document),
    markdownUrl: `${basePath}api/markdown?path=${encodeURIComponent(document.path)}`,
    ...(document.apiReference ? { apiReference: document.apiReference } : {}),
    html: rendered.html,
    headings: rendered.headings,
    presentation: rendered.presentation,
    updatedAt: document.updatedAt,
    createdAt: document.createdAt,
    icon: icon.name,
    iconColor: icon.color,
    iconColors: icon.colors
  };
  if (!options.links) renderCache.set(cacheKey, result);
  return result;
}

function makeSearchSnippet(plain, query) {
  const text = String(plain || "").replace(/\n/g, " ");
  const lower = text.toLocaleLowerCase();
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matchIndex = Math.max(0, ...terms.map((term) => lower.indexOf(term)).filter((value) => value >= 0));
  const start = Math.max(0, matchIndex - 54);
  const end = Math.min(text.length, start + 150);
  return `${start > 0 ? "..." : ""}${text.slice(start, end)}${end < text.length ? "..." : ""}`;
}

const MAX_SEARCH_RESULT_LIMIT = 100;
// 每个文档数组只调度一次搜索索引预热；数组被索引替换后 WeakSet 自动回收。
const warmedDocumentIndexes = new WeakSet();

// 首屏响应发送后再分片构建搜索索引，避免把冷启动成本压到扫描或渲染主线程。
// 搜索请求会等待同一预热任务；预热失败时搜索路径会同步重建并返回真实错误。
function scheduleSearchWarmup(documents) {
  if (!documents || !documents.length || warmedDocumentIndexes.has(documents)) return;
  warmedDocumentIndexes.add(documents);
  setImmediate(() => {
    warmSearchIndex(documents).catch(() => { /* 交给后续搜索请求处理 */ });
  });
}

function makeSearchPage(documents, query, config, options = {}) {
  const byPath = new Map(documents.map((document) => [document.path, document]));
  const page = searchDocumentsPage(documents, query, {
    limit: options.limit ?? MAX_SEARCH_RESULT_LIMIT,
    offset: options.offset ?? 0,
    dir: options.dir || "",
    synonyms: config.search?.synonyms
  });
  return {
    total: page.total,
    results: page.results.map((result) => {
      const icon = documentIcon(config, byPath.get(result.path));
      return { ...result, icon: icon.name, iconColor: icon.color, iconColors: icon.colors };
    })
  };
}

function makeSearchResults(documents, query, config, options = {}) {
  return makeSearchPage(documents, query, config, options).results;
}

function cachedSearchPage(documents, query, config, { dir = "", offset = 0, limit = SEARCH_RESULT_LIMIT } = {}) {
  const normalized = normalizeSearchText(query);
  if (!normalized) return { total: 0, results: [] };
  let entries = searchCache.get(documents);
  if (!entries) {
    entries = new Map();
    searchCache.set(documents, entries);
  }
  const normalizedDir = normalizeSearchText(dir).replace(/\/+$/, "");
  const key = `${normalized}\0${normalizedDir}\0${offset}\0${limit}\0${JSON.stringify(config.sidebar)}\0${JSON.stringify(config.search?.synonyms || {})}`;
  if (entries.has(key)) {
    // 命中后移到队尾，实现真正的 LRU，避免热点查询被后续查询挤出。
    const cached = entries.get(key);
    entries.delete(key);
    entries.set(key, cached);
    return cached;
  }
  const page = makeSearchPage(documents, normalized, config, { dir: normalizedDir, offset, limit });
  entries.set(key, page);
  if (entries.size > SEARCH_CACHE_SIZE) entries.delete(entries.keys().next().value);
  return page;
}

function publicConfig(config, options = {}) {
  const site = config.site || {};
  const sidebar = config.sidebar || {};
  const seo = isObject(site.seo) ? site.seo : {};
  const footer = isObject(site.footer) ? site.footer : {};
  const proxy = config.api?.proxy || DEFAULT_CONFIG.api.proxy;
  // 静态产物没有服务端，必须强制关闭在线调试代理。
  const runtime = options.runtime !== false;
  const publicMedia = (value) => {
    if (!isObject(value)) return typeof value === "string" ? value : "";
    return { src: typeof value.src === "string" ? value.src : "", url: typeof value.url === "string" ? value.url : "", alt: typeof value.alt === "string" ? value.alt : "" };
  };
  return {
    home: config.home || "",
    site: {
      url: site.url || "",
      brand: isObject(site.brand) ? { name: site.brand.name, accent: site.brand.accent } : site.brand,
      context: String(site.context || "文档"),
      eyebrow: String(site.eyebrow || "DOCUMENTATION"),
      title: String(site.title || "我的文档"),
      description: String(site.description || ""),
      logo: publicMedia(site.logo),
      favicon: publicMedia(site.favicon),
      ico: publicMedia(site.ico),
      themeColor: normalizeColorValue(site.themeColor),
      seo: {
        title: String(seo.title || ""),
        description: String(seo.description || ""),
        keywords: Array.isArray(seo.keywords) ? seo.keywords.filter((item) => typeof item === "string") : String(seo.keywords || ""),
        image: publicMedia(seo.image),
        ogImage: publicMedia(seo.ogImage),
        author: String(seo.author || ""),
        robots: String(seo.robots || ""),
        canonical: String(seo.canonical || ""),
        themeColor: normalizeColorValue(seo.themeColor)
      },
      footer: {
        copyright: String(footer.copyright || ""),
        icp: String(footer.icp || ""),
        beian: String(footer.beian || ""),
        links: normalizeFooterLinks(footer.links)
      }
    },
    topbar: {
      version: config.topbar?.version || "",
      links: Array.isArray(config.topbar?.links) ? config.topbar.links : [],
      search: config.topbar?.search !== false,
      themeToggle: config.topbar?.themeToggle !== false,
      llmTools: config.topbar?.llmTools !== false
    },
    markdown: {
      code: {
        highlight: config.markdown?.code?.highlight !== false,
        lineNumbers: config.markdown?.code?.lineNumbers !== false,
        copy: config.markdown?.code?.copy !== false,
        wrap: config.markdown?.code?.wrap === true
      }
    },
    sidebar: {
      sort: sidebar.sort,
      iconStrategy: sidebar.iconStrategy,
      expandMode: sidebar.expandMode,
      indent: sidebar.indent,
      iconColor: sidebar.iconColor,
      iconPalette: sidebar.iconPalette,
      defaultFileIcon: sidebar.defaultFileIcon,
      defaultFolderIcon: sidebar.defaultFolderIcon,
      icons: isObject(sidebar.icons) ? sidebar.icons : {},
      fileIcons: isObject(sidebar.fileIcons) ? sidebar.fileIcons : {},
      folderIcons: isObject(sidebar.folderIcons) ? sidebar.folderIcons : {}
    },
    api: {
      proxy: {
        enabled: runtime && proxy.enabled !== false,
        allow: Array.isArray(proxy.allow) ? proxy.allow : []
      }
    },
    search: {
      synonyms: isObject(config.search?.synonyms) ? config.search.synonyms : {}
    }
  };
}

function serializeInlineJson(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function replaceHeadMeta(template, attribute, name, value) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`<meta\\s+${attribute}="${escapedName}"\\s+content="[^"]*"\\s*/?>`, "i");
  return template.replace(pattern, () => `<meta ${attribute}="${escapeHtml(name)}" content="${escapeHtml(value)}" />`);
}

function upsertOptionalHeadMeta(template, attribute, name, value) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`\\s*<meta\\s+${attribute}="${escapedName}"\\s+content="[^"]*"\\s*/?>`, "gi");
  if (!value) return template.replace(pattern, "");
  const tag = `<meta ${attribute}="${escapeHtml(name)}" content="${escapeHtml(value)}" />`;
  if (pattern.test(template)) {
    let replaced = false;
    return template.replace(pattern, () => {
      if (replaced) return "";
      replaced = true;
      return `\n    ${tag}`;
    });
  }
  const robotsPattern = /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/i;
  if (robotsPattern.test(template)) {
    return template.replace(robotsPattern, (match) => `${match}\n    ${tag}`);
  }
  return template.replace(/<\/head>/i, () => `    ${tag}\n  </head>`);
}

function rewriteDynamicTemplate(html, basePath) {
  if (!basePath || basePath === "/") return html;
  return html
    .replace(/\bhref="([^"]+)"/gi, (match, target) => {
      const normalized = target.replace(/^\/+/, "");
      if ((STATIC_RESOURCE_PATHS.has(`/${normalized}`) && normalized.endsWith(".css")) || normalized === "vendor/katex/katex.min.css") {
        return `href="${basePath}${normalized}"`;
      }
      return match;
    })
    .replace(/\bsrc="([^"]+)"/gi, (match, target) => {
      const normalized = target.replace(/^\/+/, "");
      if (STATIC_RESOURCE_PATHS.has(`/${normalized}`) && normalized.endsWith(".js")) {
        return `src="${basePath}${normalized}"`;
      }
      return match;
    })
    .replace(/(<a\s+class="brand"\s+href=")[^"]*"/i, `$1${escapeHtml(basePath)}"`);
}

function renderPage(template, config, documentData, pageUrl, options = {}) {
  const dynamicBase = options.staticData ? "" : siteBasePath(config);
  const effectiveBase = options.staticData ? (options.staticData?.staticBuild?.base || "/") : dynamicBase;
  const seo = seoValues(config, documentData, pageUrl, options);
  if (options.notFound) seo.robots = "noindex,follow";
  let html = template.replace(/<title>[^<]*<\/title>/i, () => `<title>${escapeHtml(seo.title)}</title>`);
  [
    ["name", "description", seo.description],
    ["name", "keywords", seo.keywords],
    ["name", "author", seo.author],
    ["name", "robots", seo.robots],
    ["property", "og:title", seo.title],
    ["property", "og:description", seo.description],
    ["property", "og:type", seo.type],
    ["property", "og:url", seo.url],
    ["property", "og:image", seo.image],
    ["name", "twitter:card", seo.image ? "summary_large_image" : "summary"],
    ["name", "twitter:title", seo.title],
    ["name", "twitter:description", seo.description],
    ["name", "twitter:image", seo.image]
  ].forEach(([attribute, name, value]) => { html = replaceHeadMeta(html, attribute, name, value); });
  html = upsertOptionalHeadMeta(html, "name", "theme-color", seo.themeColor);
  if (!options.staticData && dynamicBase !== "/") {
    html = upsertOptionalHeadMeta(html, "name", "docskit-base", dynamicBase);
    html = rewriteDynamicTemplate(html, dynamicBase);
  }
  const canonical = `<link rel="canonical" href="${escapeHtml(seo.canonical)}" />`;
  html = html.replace(/<link\s+rel="canonical"[^>]*>/i, () => canonical);
  // 注入主题色 CSS 变量覆盖
  const themeColors = deriveThemeColors(config.site?.themeColor);
  if (themeColors) {
    const themeStyle = `<style id="theme-color-vars">:root { --accent: ${themeColors.accent}; --accent-dark: ${themeColors.accentDark}; --accent-soft: ${themeColors.accentSoft}; --accent-pale: ${themeColors.accentPale}; }</style>`;
    html = html.replace("</head>", () => `${themeStyle}
</head>`);
  }
  const rawFavicon = config.site?.favicon || config.site?.ico;
  const configuredFavicon = isObject(rawFavicon) ? (rawFavicon.src || rawFavicon.url || "") : rawFavicon;
  const faviconSource = imageSource(rawFavicon, options.assetUrl ? options : { ...options, basePath: effectiveBase });
  const faviconType = String(configuredFavicon || "").trim().split(/[?#]/)[0].toLowerCase().endsWith(".ico") ? "image/x-icon" : "image/png";
  const favicon = `<link rel="icon" id="site-favicon"${faviconSource ? ` href="${escapeHtml(faviconSource)}" type="${faviconType}"` : ""} />`;
  html = html.replace(/<link\s+rel="icon"\s+id="site-favicon"[^>]*>/i, () => favicon);
  const emptyContent = options.notFound
    ? `<section class="doc-section empty-document"><h1>文档不存在</h1><p>该文档可能已移动或删除，请从导航中选择其他文档。</p><a href="${escapeHtml(effectiveBase)}">返回首页</a></section>`
    : `<section class="doc-section empty-document"><h1>还没有 Markdown 文档</h1><p>把 Markdown 文件放入文档目录，然后刷新页面。</p></section>`;
  const content = documentData ? renderDocumentSection(documentData) : emptyContent;
  html = html.replace(/(<article\b[^>]*\bid="doc-content"[^>]*>)[\s\S]*?<\/article>/i, (match, opening) => `${opening}${content}</article>`);
  if (Object.prototype.hasOwnProperty.call(options, "staticData")) {
    const staticData = `<script id="docskit-static-data" type="application/json">${serializeInlineJson(options.staticData)}</script>`;
    // 静态数据必须先于运行时脚本出现，浏览器解析脚本时才能直接进入离线模式。
    const runtimeScriptPattern = /<script\s+src="[^"]*script\.js"[^>]*><\/script>/i;
    if (runtimeScriptPattern.test(html)) html = html.replace(runtimeScriptPattern, (runtimeScript) => `${staticData}${runtimeScript}`);
    else html = html.replace(/<\/body>/i, () => `${staticData}</body>`);
  }
  return html;
}

function bodyEtag(body) {
  return `"${stableHash(body).toString(16)}-${Buffer.byteLength(body)}"`;
}

function headerValue(headers, name) {
  const key = Object.keys(headers || {}).find((entry) => entry.toLowerCase() === name);
  return key ? headers[key] : "";
}

function sendBody(response, status, body, headers, options = {}) {
  const requestHeaders = options.request?.headers || {};
  const method = String(options.request?.method || "GET").toUpperCase();
  const cacheControl = String(headerValue(headers, "cache-control") || "");
  const isSuccess = status >= 200 && status < 300;
  // RFC 9110 §13.2.1：错误和重定向状态不参与 304 条件判断，no-store 响应也不生成无意义 ETag。
  const emitEtag = isSuccess && !/\bno-store\b/i.test(cacheControl);
  const allowConditional = isSuccess && (method === "GET" || method === "HEAD");
  const baseEtag = emitEtag ? (options.etag || bodyEtag(body)) : "";
  const contentType = headerValue(headers, "content-type");
  const compressible = options.compress !== false && compression.isCompressibleType(contentType);
  const encoding = compressible ? compression.selectEncoding(headerValue(requestHeaders, "accept-encoding"), contentType) : "";
  const encoded = encoding ? compression.encodeBody(body, encoding) : null;
  // 压缩表示使用独立 ETag，避免缓存把不同内容编码当成同一份响应。
  const etag = emitEtag ? (encoded ? compression.variantEtag(baseEtag, encoding) : baseEtag) : "";
  const responseHeadersValue = assets.responseHeaders({
    ...headers,
    ...(etag ? { ETag: etag } : {}),
    ...(compressible ? { Vary: compression.varyValue(headerValue(headers, "vary")) } : {}),
    ...(encoded ? { "Content-Encoding": encoding } : {})
  });
  if (allowConditional && etag && assets.ifNoneMatchMatches(headerValue(requestHeaders, "if-none-match"), etag)) {
    response.writeHead(304, responseHeadersValue);
    response.end();
    return;
  }
  const payload = encoded || body;
  response.writeHead(status, {
    ...responseHeadersValue,
    "Content-Length": encoded ? encoded.length : (options.contentLength || Buffer.byteLength(body))
  });
  response.end(method === "HEAD" ? undefined : payload);
}

function jsonResponse(response, status, payload, options = {}) {
  const body = JSON.stringify(payload);
  sendBody(response, status, body, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": options.cacheControl || "no-cache, must-revalidate" }, options);
}

function sendJsonBody(response, status, body, options = {}) {
  sendBody(response, status, body, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": options.cacheControl || "no-cache, must-revalidate" }, options);
}

function getSiteCache(options) {
  if (typeof options.loadConfig === "function" || typeof options.getDocumentIndex === "function") {
    let cache = scopedSiteCaches.get(options);
    if (!cache) {
      cache = new Map();
      scopedSiteCaches.set(options, cache);
    }
    return cache;
  }
  return publishedSiteCache;
}

function buildBootstrapBody(snapshot, health) {
  const healthSignature = JSON.stringify(health);
  if (snapshot.bootstrap && snapshot.bootstrapHealthSignature === healthSignature) {
    return snapshot.bootstrap;
  }
  const basePath = siteBasePath(snapshot.config);
  const payload = {
    config: snapshot.configData,
    health,
    basePath,
    llmsUrl: `${basePath}llms.txt`,
    llmsFullUrl: `${basePath}llms-full.txt`,
    tree: snapshot.tree,
    defaultPath: snapshot.preferred ? snapshot.preferred.path : "",
    documents: snapshot.documents.map((document) => {
      const icon = documentIcon(snapshot.config, document);
      return { path: document.path, title: document.title, description: document.description, icon: icon.name, iconColor: icon.color, iconColors: icon.colors, createdAt: document.createdAt };
    })
  };
  const body = JSON.stringify(payload);
  const bootstrap = { body, etag: bodyEtag(body), contentLength: Buffer.byteLength(body) };
  snapshot.bootstrap = bootstrap;
  snapshot.bootstrapHealthSignature = healthSignature;
  return bootstrap;
}

function buildPublishedResult(snapshot, indexHealth, configStatus, validationError) {
  const effectiveIndexHealth = indexHealth || { status: "ready" };
  const effectiveConfigStatus = configStatus || { status: "ready" };
  const publishHealth = validationError ? {
    status: "degraded",
    error: {
      code: validationError.statusCode || 422,
      message: validationError.publicMessage || "站点发布校验失败，正在使用上一份有效快照"
    }
  } : { status: "ready" };
  const health = {
    index: effectiveIndexHealth,
    configuration: effectiveConfigStatus,
    ...(validationError ? { publish: publishHealth } : {})
  };
  const degraded = effectiveIndexHealth.status === "degraded"
    || effectiveConfigStatus.status === "degraded"
    || publishHealth.status === "degraded";
  return {
    snapshot,
    documents: snapshot.documents,
    config: snapshot.config,
    tree: snapshot.tree,
    preferred: snapshot.preferred,
    connectSources: snapshot.connectSources,
    bootstrap: buildBootstrapBody(snapshot, health),
    health,
    degraded
  };
}

function resolvePublishedSite(siteCache, docsDir, index, config, configStatus = { status: "ready" }) {
  const cacheKey = path.resolve(docsDir);
  const documents = index.documents || [];
  const directoryMetadata = index.directoryMetadata || new Map();
  const configData = publicConfig(config);
  const configSignature = JSON.stringify(configData);
  const cached = siteCache.get(cacheKey);
  if (cached && cached.documents === documents && cached.directoryMetadata === directoryMetadata && cached.configSignature === configSignature) {
    if (cached.validationError) {
      if (!cached.lastValid) throw cached.validationError;
      return buildPublishedResult(cached.lastValid, index.health, configStatus, cached.validationError);
    }
    return buildPublishedResult(cached.lastValid, index.health, configStatus, null);
  }
  let tree;
  let preferred;
  try {
    tree = createTree(documents, config, directoryMetadata);
    preferred = preferredDocument(documents, config, { tree, directoryMetadata });
  } catch (error) {
    if (!cached?.lastValid) {
      siteCache.set(cacheKey, {
        documents, directoryMetadata, configSignature, lastValid: null, validationError: error
      });
      throw error;
    }
    siteCache.set(cacheKey, {
      documents, directoryMetadata, configSignature, lastValid: cached.lastValid, validationError: error
    });
    return buildPublishedResult(cached.lastValid, index.health, configStatus, error);
  }
  const snapshot = {
    config,
    configData,
    documents,
    directoryMetadata,
    tree,
    preferred,
    connectSources: index.connectSources || apiConnectSources(documents),
    bootstrap: null,
    bootstrapHealthSignature: ""
  };
  siteCache.set(cacheKey, {
    documents, directoryMetadata, configSignature, lastValid: snapshot, validationError: null
  });
  return buildPublishedResult(snapshot, index.health, configStatus, null);
}

async function handleRequest(request, response, options = {}) {
  const loadCurrentConfig = typeof options.loadConfig === "function" ? options.loadConfig : loadConfig;
  const indexLoader = typeof options.getDocumentIndex === "function" ? options.getDocumentIndex : getDocumentIndex;
  const siteCache = getSiteCache(options);
  const rootDir = options.rootDir || ROOT_DIR;
  let requestUrl;
  try { requestUrl = new URL(request.url, `http://${request.headers.host || "localhost"}`); }
  catch { throw createHttpError(400, "无效请求地址"); }
  if (!["GET", "HEAD"].includes(request.method) && !requestUrl.pathname.endsWith("/api/proxy")) return jsonResponse(response, 405, { error: "只支持 GET 和 HEAD 请求" }, { request, cacheControl: "no-store" });
  if (requestUrl.pathname === "/healthz") return jsonResponse(response, 200, { status: "ok", service: "docs-kit" }, { request, cacheControl: "no-store" });

  const current = await loadCurrentConfig();
  const { config, docsDir } = current;
  const basePath = siteBasePath(config);
  let pathname = requestUrl.pathname;
  if (basePath !== "/") {
    const normalizedRequestPath = pathname.replace(/%[0-9a-fA-F]{2}/g, (hex) => hex.toUpperCase());
    const baseWithoutSlash = basePath.slice(0, -1);
    if (normalizedRequestPath === baseWithoutSlash) pathname = "/";
    else if (normalizedRequestPath.startsWith(basePath)) pathname = `/${normalizedRequestPath.slice(basePath.length)}`;
  }
  if (!["GET", "HEAD"].includes(request.method) && pathname !== "/api/proxy") return jsonResponse(response, 405, { error: "只支持 GET 和 HEAD 请求" }, { request, cacheControl: "no-store" });
  if (pathname === "/healthz") return jsonResponse(response, 200, { status: "ok", service: "docs-kit" }, { request, cacheControl: "no-store" });

  const loadIndex = async () => {
    const index = await indexLoader(docsDir, { maxBytes: config.limits?.indexBytes });
    scheduleSearchWarmup(index.documents);
    return index;
  };
  const siteOrigin = trustedSiteOrigin(config, requestUrl);

  if (pathname === "/readyz") {
    try {
      const docsStat = await fsp.lstat(docsDir);
      if (!docsStat.isDirectory()) throw new Error("文档目录不是目录");
      const index = await loadIndex();
      const published = resolvePublishedSite(siteCache, docsDir, index, config, current.configStatus);
      return jsonResponse(response, published.degraded ? 503 : 200, {
        status: published.degraded ? "degraded" : "ready", service: "docs-kit", documents: published.documents.length,
        ...(published.degraded ? { health: published.health } : {})
      }, { request, cacheControl: "no-store" });
    } catch (error) {
      throw createHttpError(503, "文档服务尚未就绪", error);
    }
  }

  // API 在线调试代理：目标必须来自合同声明来源或站点配置白名单，浏览器只与本站通信。
  if (pathname === "/api/proxy") {
    const proxy = config.api?.proxy || DEFAULT_CONFIG.api.proxy;
    if (proxy.enabled !== true) return jsonResponse(response, 404, { error: "接口不存在" }, { request, cacheControl: "no-store" });
    const index = await loadIndex();
    const allowedOrigins = new Set([...(index.connectSources || []), ...(proxy.allow || [])]);
    const trustedSite = trustedSiteOrigin(config, requestUrl);
    const siteOrigin = trustedSite ? new URL(trustedSite).origin : requestUrl.origin;
    return handleProxyRequest(request, response, { settings: proxy, allowedOrigins, siteOrigin });
  }

  if (pathname === "/api/bootstrap") {
    const index = await loadIndex();
    const published = resolvePublishedSite(siteCache, docsDir, index, config, current.configStatus);
    return sendJsonBody(response, 200, published.bootstrap.body, {
      request, etag: published.bootstrap.etag, contentLength: published.bootstrap.contentLength
    });
  }

  if (["/api/document", "/api/markdown"].includes(pathname)) {
    const requestedPath = requestUrl.searchParams.get("path") || "";
    let filePath;
    try { filePath = safeResolve(docsDir, requestedPath); } catch (error) { return jsonResponse(response, 400, { error: "无效文档路径" }, { request, cacheControl: "no-store" }); }
    if (!/\.(md|markdown)$/i.test(filePath)) return jsonResponse(response, 400, { error: "只支持 Markdown 文档" });
    const { documents } = await loadIndex();
    const document = documents.find((item) => item.path === normalizeRelative(requestedPath));
    if (!document) return jsonResponse(response, 404, { error: "文档不存在" });
    if (pathname === "/api/markdown") {
      return sendBody(response, 200, exportMarkdown(document), { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "no-cache, must-revalidate" }, { request });
    }
    return jsonResponse(response, 200, publicDocument(document, config), { request });
  }

  if (pathname === "/api/search") {
    const query = requestUrl.searchParams.get("q") || "";
    if (query.length > MAX_SEARCH_QUERY_LENGTH) return jsonResponse(response, 400, { error: "搜索关键词过长" }, { request, cacheControl: "no-store" });
    const dir = normalizeRelative(requestUrl.searchParams.get("dir") || "");
    if (dir.split("/").includes("..") || dir.includes("\0")) return jsonResponse(response, 400, { error: "无效目录" }, { request, cacheControl: "no-store" });
    const offset = Math.max(0, Number.parseInt(requestUrl.searchParams.get("offset") || "0", 10) || 0);
    const requestedLimit = Number.parseInt(requestUrl.searchParams.get("limit") || String(SEARCH_RESULT_LIMIT), 10);
    const limit = Math.min(Math.max(Number.isSafeInteger(requestedLimit) ? requestedLimit : SEARCH_RESULT_LIMIT, 1), MAX_SEARCH_RESULT_LIMIT);
    const { documents } = await loadIndex();
    // 等待预热完成或同步补完，确保请求返回时索引已就绪；分片预热期间不阻塞事件循环。
    await warmSearchIndex(documents);
    const page = cachedSearchPage(documents, query, config, { dir, offset, limit });
    return jsonResponse(response, 200, { query, results: page.results, total: page.total, offset, limit, dir }, { request });
  }

  if (pathname === "/api/asset") {
    const requestedPath = requestUrl.searchParams.get("path") || "";
    if (/\.(md|markdown)$/i.test(requestedPath)) return jsonResponse(response, 403, { error: "不允许读取 Markdown 原文" }, { request, cacheControl: "no-store" });
    if (!assets.isPublicAssetPath(requestedPath)) return jsonResponse(response, 404, { error: "资源不存在" }, { request, cacheControl: "no-store" });
    let filePath;
    try {
      filePath = await resolveExistingFile(docsDir, requestedPath);
    } catch (error) {
      if (error.statusCode) return jsonResponse(response, error.statusCode, { error: error.publicMessage }, { request, cacheControl: "no-store" });
      return jsonResponse(response, 404, { error: "资源不存在" }, { request, cacheControl: "no-store" });
    }
    return assets.sendFile(response, filePath, { request, maxBytes: assets.assetMaxBytes(requestedPath), cacheControl: "public, max-age=300, must-revalidate" });
  }

  if (pathname === "/api/download") {
    const requestedPath = requestUrl.searchParams.get("path") || "";
    if (/\.(md|markdown)$/i.test(requestedPath)) return jsonResponse(response, 403, { error: "不允许下载 Markdown 原文" }, { request, cacheControl: "no-store" });
    if (!assets.isPublicAssetPath(requestedPath)) return jsonResponse(response, 404, { error: "资源不存在" }, { request, cacheControl: "no-store" });
    let filePath;
    try {
      filePath = await resolveExistingFile(docsDir, requestedPath);
    } catch (error) {
      if (error.statusCode) return jsonResponse(response, error.statusCode, { error: error.publicMessage }, { request, cacheControl: "no-store" });
      return jsonResponse(response, 404, { error: "资源不存在" }, { request, cacheControl: "no-store" });
    }
    return assets.sendFile(response, filePath, { request, maxBytes: assets.assetMaxBytes(requestedPath), cacheControl: "private, no-cache, must-revalidate", contentDisposition: "attachment" });
  }

  if (pathname.startsWith("/api/")) return jsonResponse(response, 404, { error: "接口不存在" });

  if (pathname === "/" || pathname === "/index.html") {
    const index = await loadIndex();
    const published = resolvePublishedSite(siteCache, docsDir, index, config, current.configStatus);
    const requestedPath = normalizeRelative(requestUrl.searchParams.get("doc") || "");
    const selected = requestedPath ? published.documents.find((document) => document.path === requestedPath) : published.preferred;
    const templatePath = await resolveExistingFile(rootDir, "index.html");
    const template = await fsp.readFile(templatePath, "utf8");
    const documentData = selected ? publicDocument(selected, published.config) : null;
    const status = requestedPath && !selected ? 404 : 200;
    return sendBody(response, status, renderPage(template, published.config, documentData, documentPageUrl(published.config, requestedPath, requestUrl), { notFound: status === 404 }), {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache, must-revalidate",
      "Content-Security-Policy": assets.contentSecurityPolicy(published.connectSources)
    }, { request });
  }

  if (["/llms.txt", "/llms-full.txt"].includes(pathname)) {
    const { documents } = await loadIndex();
    return sendBody(response, 200, renderLlms(documents, config, { full: pathname === "/llms-full.txt" }), { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache, must-revalidate" }, { request });
  }
  if (pathname === "/robots.txt") return sendBody(response, 200, renderRobots(config, siteOrigin), { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache, must-revalidate" }, { request });
  if (pathname === "/sitemap.xml") {
    const { documents } = await loadIndex();
    return sendBody(response, 200, renderSitemap(documents, siteOrigin), { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-cache, must-revalidate" }, { request });
  }

  if (pathname === `/${SKILL_ARCHIVE_PATH}`) {
    const archive = await createSkillArchive(rootDir);
    return sendBody(response, 200, archive, {
      "Content-Type": "application/zip",
      "Content-Disposition": assets.contentDisposition(SKILL_ARCHIVE_PATH, "attachment"),
      "Cache-Control": "public, max-age=3600, must-revalidate"
    }, { request });
  }

  const vendorPath = assets.vendorResourcePath(pathname);
  if (!STATIC_RESOURCE_PATHS.has(pathname) && !vendorPath) return jsonResponse(response, 404, { error: "页面不存在" }, { request, cacheControl: "no-store" });
  let staticPath;
  try { staticPath = await resolveExistingFile(rootDir, vendorPath || pathname.slice(1)); } catch (error) {
    if (error.statusCode) return jsonResponse(response, error.statusCode, { error: error.publicMessage }, { request, cacheControl: "no-store" });
    throw error;
  }
  // 代码资源没有内容指纹，发布后必须重新验证，仍允许通过 ETag 返回 304。
  const isCodeResource = [".js", ".css"].includes(path.extname(staticPath).toLowerCase());
  return assets.sendFile(response, staticPath, {
    request,
    maxBytes: MAX_ASSET_BYTES,
    cacheControl: isCodeResource ? "no-cache, must-revalidate" : "public, max-age=3600, must-revalidate"
  });
}

function createServer(options = {}) {
  const requestHandler = options.handleRequest || ((request, response) => handleRequest(request, response, options));
  return http.createServer((request, response) => {
    Promise.resolve().then(() => requestHandler(request, response)).catch((error) => {
      if (error.statusCode >= 500 || !error.statusCode) console.error(error);
      if (!response.headersSent) {
        const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
        const message = error.publicMessage || (status >= 500 ? "服务器内部错误" : "请求无法处理");
        jsonResponse(response, status, { error: message }, { request, cacheControl: "no-store" });
      }
      else response.end();
    });
  });
}

function startServer() {
  // 显式启动时才准备浏览器产物，导入业务模块与单测不产生构建副作用。
  require("./build-highlight").ensureBundle();
  require("./build-api-renderer").ensureBundle();
  return startServerRuntime({ createServer, closeDocumentIndexWatchers, port, host, cliArgs, resolveFromRoot });
}

if (require.main === module) startServer();

module.exports = {
  DEFAULT_CONFIG,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_MARKDOWN_BYTES,
  MAX_ASSET_BYTES,
  MAX_MEDIA_BYTES,
  MAX_DOWNLOAD_BYTES,
  INDEX_POLL_INTERVAL_MS,
  RELAXED_INDEX_POLL_INTERVAL_MS,
  MAX_DIRECTORY_DEPTH,
  MAX_DOCUMENT_COUNT,
  MAX_NAVIGATION_CHILDREN,
  MAX_NAVIGATION_NODES,
  MAX_DIRECTORY_WATCHERS,
  SEARCH_CACHE_SIZE,
  parseArgs,
  mergeConfig,
  resolveFromRoot,
  pathSetting,
  configFileSignature,
  readConfigFile,
  loadConfig,
  normalizeRelative,
  safeResolve,
  assertNoSymlink,
  resolveExistingFile,
  isPublicAssetPath: assets.isPublicAssetPath,
  toPosix,
  parseValue,
  splitFrontMatter,
  stripMarkdown,
  humanizeName,
  firstHeading,
  firstParagraph,
  compareNames,
  stableHash,
  iconValue,
  selectStableIcon,
  creationTime,
  findConfiguredIcon,
  strategyIconColors,
  resolveIcon,
  scanDocuments,
  scanFilesystemSignature,
  createDocumentIndexState,
  markDocumentIndexDirty,
  syncDirectoryWatchers,
  getDocumentIndex,
  sortNodes,
  createTree,
  preferredDocument,
  renderInline,
  parseMarkdown,
  renderMarkdown,
  documentIcon,
  publicDocument,
  makeSearchSnippet,
  makeSearchResults,
  publicConfig,
  renderPage,
  renderRobots,
  renderSitemap,
  assetMaxBytes: assets.assetMaxBytes,
  parseByteRange: assets.parseByteRange,
  jsonResponse,
  sendFile: assets.sendFile,
  handleRequest,
  createServer,
  closeDocumentIndexWatchers,
  startServer
};
