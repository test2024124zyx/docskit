"use strict";

const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { AUDIO_EXTENSIONS, DOWNLOAD_EXTENSIONS, VIDEO_EXTENSIONS } = require("./media-types");
const { normalizeSiteUrl } = require("./server-seo");

const ROOT_DIR = __dirname;
const DEFAULT_PORT = 3000;
const DEFAULT_DOCS_DIR = "docs";
const CONFIG_FILE_NAME = "docs.config.json";
const SEARCH_RESULT_LIMIT = 30;
const MAX_SEARCH_QUERY_LENGTH = 200;
const MAX_MARKDOWN_BYTES = 5 * 1024 * 1024;
const MAX_ASSET_BYTES = 10 * 1024 * 1024;
const MAX_MEDIA_BYTES = 512 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
// watcher 用于即时失效，低频签名检查用于兜底漏掉的文件系统事件。
const INDEX_POLL_INTERVAL_MS = 2000;
// 目录监听覆盖全部目录时，兜底签名扫描可以显著放慢；监听不可用时仍使用基础间隔。
const RELAXED_INDEX_POLL_INTERVAL_MS = 15000;
// 限制导航树的层级和规模，避免扫描、渲染和并发响应消耗不可控。
// 根目录为第 0 层，最多再向下 16 层目录。
const MAX_DIRECTORY_DEPTH = 16;
const MAX_DOCUMENT_COUNT = 5000;
// 每个导航节点最多 200 个直接子节点，整棵树最多 6000 个可见节点。
const MAX_NAVIGATION_CHILDREN = 200;
const MAX_NAVIGATION_NODES = 6000;
const MAX_DIRECTORY_WATCHERS = 256;
const SEARCH_CACHE_SIZE = 50;
// 按常见 1-2 KB 正文和 5000 篇文档留出余量；仍可通过 limits.indexBytes 调整。
const DEFAULT_INDEX_BYTES = 160 * 1024 * 1024;
const DEFAULT_RENDER_CACHE_BYTES = 32 * 1024 * 1024;
const INDEX_RETRY_DELAY_MS = 2000;
const CONFIG_RETRY_DELAY_MS = 1000;
const MAX_RENDER_CACHE_ENTRIES = 200;
const SKILL_INSTALL_PATH = "skills/install.md";
const SKILL_ARCHIVE_PATH = "docskit-doc-writing.zip";
const PUBLIC_ROOT_FILES = Object.freeze([SKILL_INSTALL_PATH, SKILL_ARCHIVE_PATH]);
const STATIC_RESOURCE_PATHS = new Set([
  "/", "/index.html", "/script.js", "/theme-init.js",
  "/css/base.css", "/css/layout.css", "/css/markdown.css", "/css/reader.css", "/css/api.css", "/css/overrides.css", "/css/print.css",
  "/robots.txt", "/sitemap.xml",
  "/search-core.js", "/code-block-core.js", "/client-search.js", "/client-navigation.js", "/client-api.js",
  "/client-api-renderer.js", "/client-api-snippets.js", "/client-api-headers.js", "/client-api-view.js", "/client-api-operations.js", "/document-view.js",
  "/client-reading.js", "/client-library.js", "/client-llm-tools.js", "/client-viewer.js", "/client-annotation.js", "/client-find.js",
  ...PUBLIC_ROOT_FILES.map((relativePath) => `/${relativePath}`)
]);
const PUBLIC_ASSET_EXTENSIONS = new Set([
  ".avif", ".bmp", ".gif", ".ico", ".jpeg", ".jpg", ".otf", ".png", ".svg", ".webp", ".woff", ".woff2",
  ".7z", ".csv", ".doc", ".docx", ".epub", ".gz", ".json", ".log", ".pdf", ".ppt", ".pptx", ".rar", ".rtf", ".tar", ".tgz", ".txt", ".xls", ".xlsx", ".xml", ".zip",
  ...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS, ...DOWNLOAD_EXTENSIONS
]);
const SORT_MODE_CREATED_AT = "createdAt";
const SORT_MODE_LOCALE = "locale";
const DEFAULT_SORT_MODE = SORT_MODE_CREATED_AT;
const ICON_STRATEGY_DEFAULT = "default";
const ICON_STRATEGY_MODERN = "modern";
const ICON_STRATEGY_MIXED = "mixed";
const DEFAULT_ICON_STRATEGY = ICON_STRATEGY_DEFAULT;
const EXPAND_MODE_ALL = "all";
const EXPAND_MODE_ACCORDION = "accordion";
const DEFAULT_EXPAND_MODE = EXPAND_MODE_ALL;
const DEFAULT_NAV_INDENT = 12;
const MIN_NAV_INDENT = 0;
const MAX_NAV_INDENT = 48;
const DEFAULT_FILE_ICON = "file-markdown";
const DEFAULT_FOLDER_ICON = "folder";
const DEFAULT_ICON_PALETTE = ["#3370ff", "#7c3aed", "#0f9d8a", "#d97706", "#d95850", "#0891b2", "#4f46e5", "#65a30d"];
const MONO_FILE_ICONS = ["file-markdown", "file-text", "file", "file-plus", "file-code", "file-check", "file-cog", "file-search", "book-open", "scroll-text", "newspaper", "notebook-tabs", "text"];
const MONO_FOLDER_ICONS = ["folder", "folder-open", "folder-plus", "folder-tree", "folder-cog", "folder-search", "folder-check"];
const COLOR_FILE_ICONS = ["file-markdown", "file-text", "file-code", "book-open", "newspaper", "scroll-text", "graduation-cap", "notebook-tabs", "rocket", "palette", "sparkles", "flag"];
const COLOR_FOLDER_ICONS = ["folder", "folder-open", "folder-tree", "folder-cog", "folder-git-2", "layers", "network", "workflow", "package", "blocks"];
const MULTICOLOR_ICON_COLOR_COUNT = 3;
// API 在线调试代理：目标必须来自合同声明或显式白名单，并受大小、超时与并发限制。
const DEFAULT_PROXY_REQUEST_BYTES = 10 * 1024 * 1024;
const DEFAULT_PROXY_RESPONSE_BYTES = 20 * 1024 * 1024;
const DEFAULT_PROXY_TIMEOUT_MS = 30000;
const DEFAULT_PROXY_MAX_CONCURRENT = 16;
const MAX_PROXY_REQUEST_BYTES = 64 * 1024 * 1024;
const MAX_PROXY_RESPONSE_BYTES = 64 * 1024 * 1024;
const MIN_PROXY_TIMEOUT_MS = 1000;
const MAX_PROXY_TIMEOUT_MS = 120000;
const MAX_PROXY_CONCURRENT = 64;
const MAX_PROXY_ORIGINS = 64;
const MAX_PROXY_ORIGIN_BYTES = 8192;
const DEFAULT_CODE_CONFIG = {
  highlight: true,
  lineNumbers: true,
  copy: true,
  wrap: false
};
const MAX_SEARCH_SYNONYMS = 100;
const MAX_SEARCH_SYNONYM_VALUES = 10;
const MAX_SEARCH_SYNONYM_LENGTH = 40;
const DEFAULT_CONFIG = {
  docsDir: DEFAULT_DOCS_DIR,
  home: "",
  limits: { indexBytes: DEFAULT_INDEX_BYTES, renderCacheBytes: DEFAULT_RENDER_CACHE_BYTES },
  site: {
    url: "",
    brand: { name: "docs", accent: "kit" },
    context: "文档",
    eyebrow: "DOCUMENTATION",
    title: "我的文档",
    description: "按目录组织的 Markdown 知识库",
    logo: "",
    favicon: "",
    ico: "",
    themeColor: "",
    seo: {
      title: "",
      description: "",
      keywords: "",
      image: "",
      author: "",
      robots: "",
      canonical: "",
      themeColor: ""
    },
    footer: {
      copyright: "",
      icp: "",
      beian: "",
      links: []
    }
  },
  topbar: {
    version: "",
    links: [],
    search: true,
    themeToggle: true,
    llmTools: true
  },
  markdown: {
    code: DEFAULT_CODE_CONFIG
  },
  search: {
    synonyms: {}
  },
  sidebar: {
    sort: DEFAULT_SORT_MODE,
    iconStrategy: DEFAULT_ICON_STRATEGY,
    expandMode: DEFAULT_EXPAND_MODE,
    indent: DEFAULT_NAV_INDENT,
    iconColor: "",
    iconPalette: DEFAULT_ICON_PALETTE,
    defaultFileIcon: "",
    defaultFolderIcon: "",
    icons: {},
    footer: {}
  },
  api: {
    proxy: {
      enabled: true,
      allow: [],
      allowPrivateNetworks: false,
      maxRequestBytes: DEFAULT_PROXY_REQUEST_BYTES,
      maxResponseBytes: DEFAULT_PROXY_RESPONSE_BYTES,
      timeoutMs: DEFAULT_PROXY_TIMEOUT_MS,
      maxConcurrent: DEFAULT_PROXY_MAX_CONCURRENT
    }
  }
};

const configCache = new Map();
const configInflight = new Map();
let configReadSequence = 0;

function configValidationError(message) {
  const error = new Error(message);
  error.isConfigValidation = true;
  return error;
}

function summarizeConfigError(error) {
  if (error instanceof SyntaxError) return "JSON 语法无效";
  if (typeof error?.code === "string" && error.code) return `文件读取失败（${error.code}）`;
  if (error?.isConfigValidation) return error.message;
  return "配置校验失败";
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--docs") args.docsDir = argv[index + 1];
    if (argv[index] === "--config") args.configPath = argv[index + 1];
    if (argv[index] === "--port") args.port = argv[index + 1];
  }
  return args;
}

const cliArgs = parseArgs(process.argv.slice(2));
const port = Number(cliArgs.port || process.env.PORT || DEFAULT_PORT);
const host = process.env.HOST || "127.0.0.1";

function isObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function normalizeSortMode(value) {
  const aliases = {
    created: SORT_MODE_CREATED_AT,
    creation: SORT_MODE_CREATED_AT,
    creationTime: SORT_MODE_CREATED_AT,
    name: SORT_MODE_LOCALE,
    title: SORT_MODE_LOCALE,
    localeCompare: SORT_MODE_LOCALE
  };
  const normalized = aliases[value] || value;
  return normalized === SORT_MODE_LOCALE ? SORT_MODE_LOCALE : DEFAULT_SORT_MODE;
}

function normalizeIconStrategy(value) {
  return [ICON_STRATEGY_DEFAULT, ICON_STRATEGY_MODERN, ICON_STRATEGY_MIXED].includes(value) ? value : DEFAULT_ICON_STRATEGY;
}

function normalizeExpandMode(value) {
  return value === EXPAND_MODE_ACCORDION ? EXPAND_MODE_ACCORDION : DEFAULT_EXPAND_MODE;
}

function normalizeIndent(value) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return DEFAULT_NAV_INDENT;
  return Math.min(MAX_NAV_INDENT, Math.max(MIN_NAV_INDENT, numericValue));
}

function normalizeBoolean(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}

function normalizeCodeConfig(value) {
  const input = isObject(value) ? value : {};
  return {
    ...DEFAULT_CODE_CONFIG,
    highlight: normalizeBoolean(input.highlight, DEFAULT_CODE_CONFIG.highlight),
    lineNumbers: normalizeBoolean(input.lineNumbers, DEFAULT_CODE_CONFIG.lineNumbers),
    copy: normalizeBoolean(input.copy, DEFAULT_CODE_CONFIG.copy),
    wrap: normalizeBoolean(input.wrap, DEFAULT_CODE_CONFIG.wrap)
  };
}

// 白名单只接受来源（origin），避免配置项携带路径后与合同声明产生歧义。
function normalizeProxyOrigin(value, index) {
  const label = Number.isInteger(index) ? `api.proxy.allow[${index}]` : "api.proxy.allow";
  if (typeof value !== "string" || !value.trim()) throw configValidationError(`${label} 必须是 HTTP(S) 来源地址`);
  let parsed;
  try { parsed = new URL(value.trim()); }
  catch { throw configValidationError(`${label} 必须是有效的 HTTP(S) 来源地址`); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw configValidationError(`${label} 只接受不含路径、查询和凭据的 HTTP(S) 来源`);
  }
  return parsed.origin;
}

function normalizeProxyOrigins(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw configValidationError("api.proxy.allow 必须是数组");
  const origins = [...new Set(value.map((item, index) => normalizeProxyOrigin(item, index)))];
  if (origins.length > MAX_PROXY_ORIGINS) throw configValidationError(`api.proxy.allow 不能超过 ${MAX_PROXY_ORIGINS} 项`);
  if (Buffer.byteLength(origins.join(" ")) > MAX_PROXY_ORIGIN_BYTES) throw configValidationError(`api.proxy.allow 超过 ${MAX_PROXY_ORIGIN_BYTES} 字节`);
  return origins;
}

function normalizeProxyBytes(value, fallback, maxBytes, label) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0 || value > maxBytes) throw configValidationError(`${label} 必须是 1-${maxBytes} 之间的整数`);
  return value;
}

function normalizeProxyTimeout(value) {
  if (value === undefined) return DEFAULT_PROXY_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || value < MIN_PROXY_TIMEOUT_MS || value > MAX_PROXY_TIMEOUT_MS) {
    throw configValidationError(`api.proxy.timeoutMs 必须是 ${MIN_PROXY_TIMEOUT_MS}-${MAX_PROXY_TIMEOUT_MS} 之间的整数`);
  }
  return value;
}

function normalizeProxyConcurrency(value) {
  if (value === undefined) return DEFAULT_PROXY_MAX_CONCURRENT;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_PROXY_CONCURRENT) {
    throw configValidationError(`api.proxy.maxConcurrent 必须是 1-${MAX_PROXY_CONCURRENT} 之间的整数`);
  }
  return value;
}

// 配置错误直接抛出，让运维在发布站点前发现代理来源或预算问题。
function normalizeApiConfig(value) {
  const input = isObject(value) ? value : {};
  const proxy = isObject(input.proxy) ? input.proxy : {};
  return {
    proxy: {
      enabled: normalizeBoolean(proxy.enabled, DEFAULT_CONFIG.api.proxy.enabled),
      allow: normalizeProxyOrigins(proxy.allow),
      allowPrivateNetworks: normalizeBoolean(proxy.allowPrivateNetworks, DEFAULT_CONFIG.api.proxy.allowPrivateNetworks),
      maxRequestBytes: normalizeProxyBytes(proxy.maxRequestBytes, DEFAULT_PROXY_REQUEST_BYTES, MAX_PROXY_REQUEST_BYTES, "api.proxy.maxRequestBytes"),
      maxResponseBytes: normalizeProxyBytes(proxy.maxResponseBytes, DEFAULT_PROXY_RESPONSE_BYTES, MAX_PROXY_RESPONSE_BYTES, "api.proxy.maxResponseBytes"),
      timeoutMs: normalizeProxyTimeout(proxy.timeoutMs),
      maxConcurrent: normalizeProxyConcurrency(proxy.maxConcurrent)
    }
  };
}

function normalizeSearchSynonyms(value) {
  if (!isObject(value)) return {};
  const result = {};
  let count = 0;
  for (const [rawKey, rawValues] of Object.entries(value)) {
    if (count >= MAX_SEARCH_SYNONYMS) break;
    const key = typeof rawKey === "string" ? rawKey.trim() : "";
    if (!key || key.length > MAX_SEARCH_SYNONYM_LENGTH || !Array.isArray(rawValues)) continue;
    const values = [...new Set(rawValues
      .filter((item) => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item && item.length <= MAX_SEARCH_SYNONYM_LENGTH))].slice(0, MAX_SEARCH_SYNONYM_VALUES);
    if (!values.length) continue;
    result[key] = values;
    count += 1;
  }
  return result;
}

function normalizeSearchConfig(value) {
  const input = isObject(value) ? value : {};
  return { synonyms: normalizeSearchSynonyms(input.synonyms) };
}

function normalizeIconPalette(value) {
  const source = Array.isArray(value) ? value : DEFAULT_ICON_PALETTE;
  const palette = source.map(normalizeColorValue).filter(Boolean);
  return palette.length ? palette : [...DEFAULT_ICON_PALETTE];
}

function normalizeColorValue(value) {
  if (typeof value !== "string") return "";
  const color = value.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(color)) return color;
  if (/^(?:rgb|rgba|hsl|hsla)\([^()]+\)$/i.test(color)) return color;
  if (/^[a-z]+$/i.test(color)) return color;
  return "";
}

function safeLinkValue(value) {
  if (typeof value !== "string") return "";
  const link = value.trim();
  if (!link || /^(?:javascript|vbscript|file):/i.test(link)) return "";
  if (/^(?:https?:|mailto:|tel:|\/|#)/i.test(link)) return link;
  return /^[\w./?%#=&:+-]+$/i.test(link) ? link : "";
}

function iconValue(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function normalizeRelative(value) {
  return String(value || "").replace(/\\/g, "/").replace(/^\/+/, "");
}

function normalizeHome(value) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value.includes("\0") || value.split(/[\\/]/).includes("..") || !/\.(md|markdown)$/i.test(value)) {
    throw configValidationError("首页必须是文档目录中的 Markdown 路径");
  }
  return normalizeRelative(value);
}

function normalizeByteBudget(value, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) throw configValidationError("字节预算必须为正整数");
  return value;
}

function normalizeTopbarLinks(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (!isObject(item)) return null;
    const label = typeof item.label === "string" ? item.label.trim() : "";
    const configuredPath = typeof (item.path || item.doc) === "string" ? String(item.path || item.doc).trim() : "";
    const href = safeLinkValue(item.href);
    const icon = iconValue(item.icon);
    if (!label || (!configuredPath && !href)) return null;
    if (configuredPath && (configuredPath.includes("\0") || configuredPath.split(/[\\/]/).includes(".."))) return null;
    return {
      label,
      ...(configuredPath ? { path: normalizeRelative(configuredPath) } : {}),
      ...(href ? { href } : {}),
      ...(icon ? { icon } : {}),
      ...(item.external === true ? { external: true } : {})
    };
  }).filter(Boolean);
}

function normalizeFooterLinks(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (typeof item === "string") return item.trim();
    if (!isObject(item)) return null;
    const label = typeof (item.label || item.text) === "string" ? String(item.label || item.text).trim() : "";
    const href = safeLinkValue(item.href);
    if (!label) return null;
    return { label, ...(href ? { href } : {}), ...(item.external === true ? { external: true } : {}) };
  }).filter(Boolean);
}

// 统一归一化配置，避免错误值影响导航、品牌和页脚的运行时行为。
function mergeConfig(source) {
  const input = isObject(source) ? source : {};
  const siteInput = isObject(input.site) ? input.site : {};
  const brand = isObject(siteInput.brand) ? siteInput.brand : {};
  const seo = isObject(siteInput.seo) ? siteInput.seo : {};
  const footer = isObject(siteInput.footer) ? siteInput.footer : {};
  const topbar = isObject(input.topbar) ? input.topbar : {};
  const markdownInput = isObject(input.markdown) ? input.markdown : {};
  const sidebarInput = isObject(input.sidebar) ? input.sidebar : {};
  const limits = isObject(input.limits) ? input.limits : {};
  const sidebar = {
    ...DEFAULT_CONFIG.sidebar,
    ...sidebarInput,
    sort: normalizeSortMode(sidebarInput.sort),
    iconStrategy: normalizeIconStrategy(sidebarInput.iconStrategy),
    expandMode: normalizeExpandMode(sidebarInput.expandMode),
    indent: normalizeIndent(sidebarInput.indent),
    iconPalette: normalizeIconPalette(sidebarInput.iconPalette)
  };
  return {
    ...DEFAULT_CONFIG,
    ...input,
    home: normalizeHome(input.home),
    limits: {
      indexBytes: normalizeByteBudget(limits.indexBytes, DEFAULT_INDEX_BYTES),
      renderCacheBytes: normalizeByteBudget(limits.renderCacheBytes, DEFAULT_RENDER_CACHE_BYTES)
    },
    site: {
      ...DEFAULT_CONFIG.site,
      ...siteInput,
      url: (() => {
        try { return normalizeSiteUrl(siteInput.url); }
        catch (error) { throw configValidationError(error.message); }
      })(),
      brand: { ...DEFAULT_CONFIG.site.brand, ...brand },
      themeColor: normalizeColorValue(siteInput.themeColor),
      seo: { ...DEFAULT_CONFIG.site.seo, ...seo, themeColor: normalizeColorValue(seo.themeColor) },
      footer: {
        ...DEFAULT_CONFIG.site.footer,
        ...footer,
        links: normalizeFooterLinks(footer.links)
      }
    },
    topbar: { ...DEFAULT_CONFIG.topbar, ...topbar, links: normalizeTopbarLinks(topbar.links) },
    markdown: {
      ...DEFAULT_CONFIG.markdown,
      ...markdownInput,
      code: normalizeCodeConfig(markdownInput.code)
    },
    sidebar: { ...sidebar, iconColor: normalizeColorValue(sidebar.iconColor) },
    api: normalizeApiConfig(input.api),
    search: normalizeSearchConfig(input.search)
  };
}

function resolveFromRoot(value) {
  if (typeof value !== "string" || !value.trim()) return ROOT_DIR;
  return path.isAbsolute(value) ? path.normalize(value) : path.resolve(ROOT_DIR, value);
}

function pathSetting(value, fallback) {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function getConfigPath() {
  const explicitPath = cliArgs.configPath || process.env.DOCS_CONFIG;
  if (explicitPath) return resolveFromRoot(explicitPath);
  const docsHint = pathSetting(cliArgs.docsDir || process.env.DOCS_DIR, DEFAULT_DOCS_DIR);
  return path.resolve(resolveFromRoot(docsHint), CONFIG_FILE_NAME);
}

function configFileSignature(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}

function isTransientConfigError(error, readError) {
  if (readError) return Boolean(readError.code) && readError.code !== "ENOENT";
  return typeof error?.code === "string" && error.code.length > 0;
}

async function readConfigFile(configPath, options = {}) {
  const now = typeof options.now === "function" ? options.now : Date.now;
  const retryDelayMs = Number.isFinite(options.retryDelayMs) && options.retryDelayMs >= 0
    ? options.retryDelayMs : CONFIG_RETRY_DELAY_MS;
  const readOrder = ++configReadSequence;
  let fileSignature;
  let readError;
  try {
    const fileStat = await fsp.stat(configPath);
    fileSignature = configFileSignature(fileStat);
  } catch (error) {
    fileSignature = `stat-error:${error.code || "error"}`;
    readError = error;
  }
  const cached = configCache.get(configPath);
  if (cached && cached.signature === fileSignature) {
    if (!cached.transient || now() < cached.retryAt) {
      if (cached.error && !cached.valid) throw cached.error;
      return cached.value;
    }
  }
  // 同一配置路径且同一文件签名的并发读取合并为一次 I/O，避免暂态失败时请求风暴；
  // 不同文件签名允许并发读取，并由单调提交顺序保证迟到的旧读取不会覆盖新快照。
  const inflightKey = `${configPath}\0${fileSignature}`;
  const existingInflight = configInflight.get(inflightKey);
  if (existingInflight && existingInflight.readOrder >= (cached?.commitOrder || 0)) {
    return existingInflight.promise;
  }
  let run;
  run = (async () => {
    try {
      if (readError) throw readError;
      const value = JSON.parse(await fsp.readFile(configPath, "utf8"));
      if (!isObject(value)) throw configValidationError("配置根节点必须是对象");
      if (value.docsDir !== undefined && (typeof value.docsDir !== "string" || !value.docsDir.trim() || value.docsDir.includes("\0"))) {
        throw configValidationError("docsDir 必须是非空目录路径");
      }
      // 完整校验之后再替换已发布配置，避免无效热更新切回默认文档目录。
      mergeConfig(value);
      const latest = configCache.get(configPath);
      if (!latest || readOrder >= (latest.commitOrder || 0)) {
        configCache.set(configPath, {
          signature: fileSignature,
          value,
          valid: true,
          error: null,
          transient: false,
          retryAt: 0,
          commitOrder: readOrder
        });
      }
      return value;
    } catch (error) {
      const latest = configCache.get(configPath);
      if (latest && readOrder < (latest.commitOrder || 0)) {
        if (latest.valid) return latest.value;
        if (latest.error) throw latest.error;
      }
      if (readError?.code === "ENOENT" && !latest?.valid) {
        configCache.set(configPath, {
          signature: fileSignature,
          value: {},
          valid: true,
          error: null,
          transient: false,
          retryAt: 0,
          commitOrder: readOrder
        });
        return {};
      }
      const diagnostic = summarizeConfigError(error);
      const sanitizedCause = new Error(diagnostic);
      if (typeof error?.code === "string" && error.code) sanitizedCause.code = error.code;
      const failure = new Error("站点配置无效或无法读取", { cause: sanitizedCause });
      failure.statusCode = 503;
      failure.publicMessage = failure.message;
      const transient = isTransientConfigError(error, readError);
      console.warn(`配置更新失败${latest?.valid ? "，继续使用上一份有效配置" : ""}：${diagnostic}`);
      configCache.set(configPath, {
        signature: fileSignature,
        value: latest?.value || {},
        valid: latest?.valid || false,
        error: failure,
        transient,
        retryAt: transient ? now() + retryDelayMs : 0,
        commitOrder: readOrder
      });
      if (!latest?.valid) throw failure;
      return latest.value;
    } finally {
      if (configInflight.get(inflightKey)?.promise === run) configInflight.delete(inflightKey);
    }
  })();
  if (!readError) configInflight.set(inflightKey, { readOrder, promise: run });
  return run;
}

function configFileStatus(configPath) {
  const cached = configCache.get(configPath);
  return cached?.error ? { status: "degraded", error: "配置更新失败，正在使用上一份有效配置" } : { status: "ready" };
}

async function loadConfig() {
  const configPath = getConfigPath();
  const parsed = await readConfigFile(configPath);
  const config = mergeConfig(parsed);
  const docsSetting = pathSetting(cliArgs.docsDir || process.env.DOCS_DIR || config.docsDir, DEFAULT_DOCS_DIR);
  return { config, configPath, docsDir: resolveFromRoot(docsSetting), configStatus: configFileStatus(configPath) };
}

function safeResolve(root, input) {
  const normalized = normalizeRelative(input);
  if (!normalized || normalized.includes("\0")) throw new Error("无效路径");
  const resolved = path.resolve(root, normalized);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("路径超出文档目录");
  return resolved;
}

module.exports = {
  ROOT_DIR,
  DEFAULT_PORT,
  DEFAULT_DOCS_DIR,
  CONFIG_FILE_NAME,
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
  DEFAULT_INDEX_BYTES,
  DEFAULT_RENDER_CACHE_BYTES,
  INDEX_RETRY_DELAY_MS,
  CONFIG_RETRY_DELAY_MS,
  MAX_RENDER_CACHE_ENTRIES,
  SKILL_INSTALL_PATH,
  SKILL_ARCHIVE_PATH,
  PUBLIC_ROOT_FILES,
  STATIC_RESOURCE_PATHS,
  PUBLIC_ASSET_EXTENSIONS,
  SORT_MODE_CREATED_AT,
  SORT_MODE_LOCALE,
  ICON_STRATEGY_DEFAULT,
  ICON_STRATEGY_MODERN,
  ICON_STRATEGY_MIXED,
  EXPAND_MODE_ALL,
  EXPAND_MODE_ACCORDION,
  DEFAULT_NAV_INDENT,
  MIN_NAV_INDENT,
  MAX_NAV_INDENT,
  DEFAULT_FILE_ICON,
  DEFAULT_FOLDER_ICON,
  DEFAULT_ICON_PALETTE,
  MONO_FILE_ICONS,
  MONO_FOLDER_ICONS,
  COLOR_FILE_ICONS,
  COLOR_FOLDER_ICONS,
  MULTICOLOR_ICON_COLOR_COUNT,
  DEFAULT_PROXY_REQUEST_BYTES,
  DEFAULT_PROXY_RESPONSE_BYTES,
  DEFAULT_PROXY_TIMEOUT_MS,
  DEFAULT_PROXY_MAX_CONCURRENT,
  MAX_PROXY_REQUEST_BYTES,
  MAX_PROXY_RESPONSE_BYTES,
  MIN_PROXY_TIMEOUT_MS,
  MAX_PROXY_TIMEOUT_MS,
  MAX_PROXY_CONCURRENT,
  MAX_PROXY_ORIGINS,
  MAX_PROXY_ORIGIN_BYTES,
  MAX_SEARCH_SYNONYMS,
  MAX_SEARCH_SYNONYM_VALUES,
  MAX_SEARCH_SYNONYM_LENGTH,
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
  normalizeProxyOrigin,
  normalizeProxyOrigins,
  normalizeApiConfig,
  normalizeSearchConfig,
  normalizeSearchSynonyms,
  mergeConfig,
  resolveFromRoot,
  pathSetting,
  configFileSignature,
  summarizeConfigError,
  readConfigFile,
  configFileStatus,
  loadConfig,
  safeResolve
};
