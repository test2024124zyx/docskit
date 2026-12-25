"use strict";

const fsp = require("node:fs").promises;
const path = require("node:path");
const {
  ROOT_DIR,
  DEFAULT_DOCS_DIR,
  CONFIG_FILE_NAME,
  SKILL_ARCHIVE_PATH,
  PUBLIC_ROOT_FILES,
  mergeConfig,
  readConfigFile,
  resolveFromRoot
} = require("./server-config");
const assets = require("./server-assets");
const {
  scanDocuments,
  createTree,
  documentIcon,
  publicDocument,
  publicConfig,
  renderPage,
  renderRobots,
  renderSitemap,
  normalizeRelative,
  compareNames,
  preferredDocument
} = require("./server");
const { writeSkillArchive } = require("./skill-archive");
const { buildBundle } = require("./build-highlight");
const { checkContent, assertContentValid } = require("./content-check");
const { apiConnectSources } = require("./server-api-policy");
const { exportMarkdown, renderLlms } = require("./server-exports");

const PROJECT_TEMPLATE_PATH = path.join(ROOT_DIR, "index.html");
const BUILD_MARKER_NAME = ".docskit-build.json";
const BUILD_MARKER = { generator: "docskit", format: 1 };
const CLIENT_FILES = ["script.js", "theme-init.js", "css/base.css", "css/layout.css", "css/markdown.css", "css/reader.css", "css/api.css", "css/overrides.css", "css/print.css", "search-core.js", "code-block-core.js", "client-search.js", "client-navigation.js", "document-view.js", "client-reading.js", "client-library.js", "client-llm-tools.js", "client-viewer.js", "client-annotation.js", "client-find.js", "client-api.js", "client-api-renderer.js", "client-api-snippets.js", "client-api-headers.js", "client-api-view.js", "client-api-operations.js"];
const CLIENT_STYLES = new Set(CLIENT_FILES.filter((file) => file.endsWith(".css")));
const CLIENT_SCRIPTS = new Set(CLIENT_FILES.filter((file) => file.endsWith(".js")));
const RUNTIME_VENDOR_CACHES = new Set(["highlight.min.js", "api-renderer.js"]);
const RESERVED_STATIC_FILES = Object.freeze([
  "index.html",
  "bootstrap.json",
  "search-index.json",
  "robots.txt",
  "sitemap.xml",
  "_headers",
  "llms.txt",
  "llms-full.txt",
  BUILD_MARKER_NAME,
  ...CLIENT_FILES,
  ...PUBLIC_ROOT_FILES,
  "vendor/mermaid.min.js",
  "vendor/highlight.min.js",
  "vendor/api-renderer.js",
  ...assets.SWAGGER_UI_FILES.map((file) => `vendor/${file}`),
  "vendor/katex/katex.min.css"
]);
const RESERVED_STATIC_DIRECTORIES = Object.freeze(["vendor/katex"]);
const REVALIDATED_RESOURCES = [...CLIENT_FILES, ...assets.SWAGGER_UI_FILES.filter((file) => /\.(js|css)$/.test(file)).map((file) => `vendor/${file}`), "vendor/api-renderer.js", "vendor/mermaid.min.js", "vendor/highlight.min.js", "vendor/katex/katex.min.css"];
const STATIC_HEADERS = [
  "/*",
  "  X-Content-Type-Options: nosniff",
  "  Referrer-Policy: strict-origin-when-cross-origin",
  "  X-Frame-Options: SAMEORIGIN",
  "  Permissions-Policy: camera=(), microphone=(), geolocation=()",
  "",
  "/assets/*.svg",
  "  Content-Security-Policy: default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'none'; object-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src data:; sandbox",
  ""
].join("\n");

function staticHeaders(documents, base) {
  const policy = assets.contentSecurityPolicy(apiConnectSources(documents));
  const securityHeaders = STATIC_HEADERS.replace("/*\n", `/*\n  Content-Security-Policy: ${policy}\n`).replace("/assets/*.svg", `${base}assets/*.svg`);
  // 固定资源名在发布后需要重新校验，避免旧脚本与新 HTML 合同混用。
  return `${securityHeaders}\n${REVALIDATED_RESOURCES.map((resource) => `${publicPath(base, resource)}\n  Cache-Control: no-cache, must-revalidate\n`).join("\n")}`;
}

function optionValue(value, fallback) {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function parseBuildArgs(argv) {
  const options = {};
  const names = new Map([
    ["--docs", "docsDir"],
    ["--config", "configPath"],
    ["--out", "outDir"],
    ["--base", "base"],
    ["--site-url", "siteUrl"]
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const token = String(argv[index] || "");
    if (token === "--help" || token === "-h") {
      options.help = true;
      continue;
    }
    const equalIndex = token.indexOf("=");
    const name = equalIndex >= 0 ? token.slice(0, equalIndex) : token;
    const optionName = names.get(name);
    if (!optionName) throw new Error(`未知构建参数: ${token}`);
    const value = equalIndex >= 0 ? token.slice(equalIndex + 1) : argv[++index];
    if (typeof value !== "string" || !value.trim() || value.startsWith("--")) throw new Error(`${name} 缺少参数值`);
    options[optionName] = value;
  }
  return options;
}

function buildHelp() {
  return [
    "用法: npm run build -- [选项]",
    "",
    "选项:",
    "  --docs <目录>       Markdown 文档目录，默认读取配置或 docs/",
    "  --config <文件>     配置文件路径",
    "  --out <目录>        静态输出目录，默认 dist/",
    "  --base <路径>       部署基路径，例如 /docs/，默认 /",
    "  --site-url <地址>   站点根地址，用于 canonical、robots 和 sitemap",
    "  --help              显示帮助"
  ].join("\n");
}

function normalizeUrlPathname(value) {
  const raw = String(value || "/").replace(/\\/g, "/");
  const withSlash = raw.startsWith("/") ? raw : `/${raw}`;
  try {
    // 遵循 WHATWG URL 路径序列化，编码空格和 Unicode 且不双重编码已有 %XX，并统一大写十六进制。
    return new URL(withSlash, "http://localhost").pathname.replace(/%[0-9a-fA-F]{2}/g, (hex) => hex.toUpperCase());
  } catch {
    return withSlash;
  }
}

function normalizeBase(value) {
  const raw = optionValue(value, "/");
  if (/[?#]/.test(raw)) throw new Error("--base 不能包含查询参数或锚点");
  if (raw === "." || raw === "./") throw new Error("--base 必须是以 / 开头的 URL 路径");
  if (raw !== "/" && !raw.startsWith("/")) throw new Error("--base 必须是以 / 开头的 URL 路径");
  const cleaned = `/${raw.replace(/^\/+|\/+$/g, "")}/`;
  if (cleaned === "//") return "/";
  const serialized = normalizeUrlPathname(cleaned);
  return serialized.endsWith("/") ? serialized : `${serialized}/`;
}

function normalizeSiteUrl(value) {
  const raw = optionValue(value, "");
  if (!raw) return "";
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (error) {
    throw new Error("--site-url 必须是完整的 http(s) 地址");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== "/" && parsed.pathname)) {
    throw new Error("--site-url 只支持不带路径、查询参数和锚点的 http(s) 地址");
  }
  return parsed.origin;
}

function encodeUrlPath(value) {
  return String(value || "").replace(/\\/g, "/").split("/").filter(Boolean).map((segment) => encodeURIComponent(segment)).join("/");
}

function publicPath(base, relativePath) {
  const serializedBase = normalizeBase(base);
  const encoded = encodeUrlPath(relativePath);
  return `${serializedBase}${encoded}`;
}

function documentOutputPath(relativePath) {
  const normalized = normalizeRelative(relativePath);
  const withoutExtension = normalized.replace(/\.(?:md|markdown)$/i, "");
  const candidate = `${withoutExtension}.html`;
  return candidate.toLowerCase() === "index.html" ? `${normalized}.html` : candidate;
}

function outputPathKey(value) {
  return normalizeRelative(value).normalize("NFC").toLowerCase();
}

function assertUniqueDocumentOutputs(documents, extraOutputs = []) {
  const outputs = new Map();
  const reservedDirs = RESERVED_STATIC_DIRECTORIES.map((dir) => ({
    raw: dir,
    key: outputPathKey(dir)
  }));
  function register(outputPath, sourceLabel) {
    const normalized = normalizeRelative(outputPath);
    // 静态产物也可能部署到大小写不敏感的文件系统。
    const key = outputPathKey(normalized);
    if (outputs.has(key)) {
      throw new Error(`静态页面输出路径冲突：${outputs.get(key)} 与 ${sourceLabel} -> ${normalized}`);
    }
    outputs.set(key, sourceLabel);
  }
  for (const reservedFile of RESERVED_STATIC_FILES) {
    register(reservedFile, `运行时保留资源 ${reservedFile}`);
  }
  for (const extra of extraOutputs) {
    if (extra && extra.outputPath) register(extra.outputPath, extra.source || extra.outputPath);
  }
  for (const document of documents) {
    const outputPath = documentOutputPath(document.path);
    const key = outputPathKey(outputPath);
    for (const dir of reservedDirs) {
      if (key === dir.key || key.startsWith(`${dir.key}/`)) {
        throw new Error(`静态页面输出路径冲突：运行时保留目录 ${dir.raw} 与 ${document.path} -> ${outputPath}`);
      }
    }
    register(outputPath, document.path);
    register(`markdown/${document.path}`, `Markdown 导出 ${document.path}`);
    register(`data/documents/${document.path}.json`, `文档数据 ${document.path}`);
  }
  for (const [outputPath, sourcePath] of outputs) {
    let parent = path.posix.dirname(outputPath);
    while (parent !== ".") {
      if (outputs.has(parent)) throw new Error(`静态页面输出路径冲突：${outputs.get(parent)} 与 ${sourcePath} -> ${outputPath}`);
      parent = path.posix.dirname(parent);
    }
  }
}

function isWithin(parent, target) {
  const relative = path.relative(path.resolve(parent), path.resolve(target));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function resolveBuildContext(options = {}) {
  const explicitDocs = optionValue(options.docsDir, optionValue(process.env.DOCS_DIR, ""));
  const preliminaryDocsDir = resolveFromRoot(explicitDocs || DEFAULT_DOCS_DIR);
  const explicitConfig = optionValue(options.configPath, optionValue(process.env.DOCS_CONFIG, ""));
  const configPath = explicitConfig ? resolveFromRoot(explicitConfig) : path.join(preliminaryDocsDir, CONFIG_FILE_NAME);
  return { explicitDocs, configPath };
}

async function loadBuildContext(options = {}) {
  const context = resolveBuildContext(options);
  let source;
  let configSource = "";
  if (options.config && typeof options.config === "object") {
    source = options.config;
    configSource = JSON.stringify(source);
  } else {
    try {
      configSource = await fsp.readFile(context.configPath, "utf8");
      source = JSON.parse(configSource);
      if (!source || typeof source !== "object" || Array.isArray(source)) {
        source = await readConfigFile(context.configPath);
      }
    } catch (error) {
      if (error.code === "ENOENT") {
        source = {};
        configSource = "{}";
      } else {
        source = await readConfigFile(context.configPath);
        configSource = JSON.stringify(source);
      }
    }
  }
  const docsSetting = context.explicitDocs || optionValue(process.env.DOCS_DIR, source.docsDir || DEFAULT_DOCS_DIR);
  return {
    config: mergeConfig(source),
    rawConfig: source,
    configSource,
    configPath: context.configPath,
    docsDir: resolveFromRoot(docsSetting)
  };
}

function sitePageUrl(siteUrl, pagePath) {
  return siteUrl ? `${siteUrl}${pagePath}` : pagePath;
}

function rewriteTemplate(template, base) {
  return template
    // 统一从 CLIENT_FILES 派生重写清单，确保根页面和深层页面加载全部样式与启动脚本。
    .replace(/\bhref="([^"]+)"/gi, (match, target) => {
      const normalized = target.replace(/^\/+/, "");
      if (CLIENT_STYLES.has(normalized) || normalized === "vendor/katex/katex.min.css") {
        return `href="${publicPath(base, normalized)}"`;
      }
      return match;
    })
    .replace(/\bsrc="([^"]+)"/gi, (match, target) => {
      const normalized = target.replace(/^\/+/, "");
      if (CLIENT_SCRIPTS.has(normalized)) return `src="${publicPath(base, normalized)}"`;
      return match;
    })
    .replace(/(<a\s+class="brand"\s+href=")[^"]*"/i, `$1${publicPath(base, "")}"`);
}

async function writeText(filePath, content) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, content, "utf8");
}

async function copyProjectRuntime(outputDir) {
  for (const fileName of CLIENT_FILES) {
    const targetPath = path.join(outputDir, fileName);
    // 样式已按模块放入 css/ 子目录，复制前需要创建对应目录。
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    await fsp.copyFile(path.join(ROOT_DIR, fileName), targetPath);
  }
  const mermaidSource = path.join(ROOT_DIR, "node_modules", "mermaid", "dist", "mermaid.min.js");
  const katexSource = path.join(ROOT_DIR, "node_modules", "katex", "dist");
  await fsp.mkdir(path.join(outputDir, "vendor"), { recursive: true });
  await fsp.copyFile(mermaidSource, path.join(outputDir, "vendor", "mermaid.min.js"));
  for (const file of assets.SWAGGER_UI_FILES) {
    await fsp.copyFile(path.join(ROOT_DIR, "node_modules", "swagger-ui-dist", file), path.join(outputDir, "vendor", file));
  }
  buildBundle({ outputPath: path.join(outputDir, "vendor", "highlight.min.js") });
  // 渲染器在本次暂存目录生成，避免复用其他构建留下的旧包。
  await writeText(path.join(outputDir, "vendor", "api-renderer.js"), require("./build-api-renderer").createBundle().code);
  await fsp.cp(katexSource, path.join(outputDir, "vendor", "katex"), { recursive: true });
}

async function copyPublicRootFiles(outputDir) {
  for (const relativePath of PUBLIC_ROOT_FILES) {
    const targetPath = path.join(outputDir, ...relativePath.split("/"));
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    if (relativePath === SKILL_ARCHIVE_PATH) await writeSkillArchive(targetPath);
    else await fsp.copyFile(path.join(ROOT_DIR, ...relativePath.split("/")), targetPath);
  }
  return PUBLIC_ROOT_FILES.length;
}

async function copyPublicAssets(docsDir, outputDir) {
  let copied = 0;
  const copiedStats = new Map();
  async function walk(directory, prefix) {
    let entries;
    try {
      entries = await fsp.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    entries.sort((left, right) => compareNames(left.name, right.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.isSymbolicLink()) continue;
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const sourcePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(sourcePath, relativePath);
        continue;
      }
      if (!entry.isFile() || !assets.isPublicAssetPath(relativePath)) continue;
      const stat = await fsp.lstat(sourcePath);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if (stat.size > assets.assetMaxBytes(relativePath)) throw new Error(`资源过大：${relativePath}`);
      const targetPath = path.join(outputDir, "assets", ...relativePath.split("/"));
      await fsp.mkdir(path.dirname(targetPath), { recursive: true });
      await fsp.copyFile(sourcePath, targetPath);
      copiedStats.set(relativePath, { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs });
      copied += 1;
    }
  }
  await walk(docsDir, "");
  return { count: copied, copiedStats };
}

function documentSummary(document, config, base) {
  const icon = documentIcon(config, document);
  return {
    path: document.path,
    title: document.title,
    description: document.description,
    icon: icon.name,
    iconColor: icon.color,
    iconColors: icon.colors,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    url: publicPath(base, documentOutputPath(document.path))
  };
}

function searchIndexDocument(document, config, base) {
  return {
    ...documentSummary(document, config, base),
    plainBody: document.plainBody,
    searchText: document.searchText,
    // 携带索引阶段已经算好的词频，浏览器首次搜索无需重新分词整篇正文。
    // 词项统计体积约为正文的三成，远小于重复的分词耗时。
    termCounts: document.termCounts,
    termLength: document.termLength,
    sections: document.sections
  };
}

function assertSafeOutput(outputDir, docsDir) {
  const resolvedOutput = path.resolve(outputDir);
  const resolvedDocs = path.resolve(docsDir);
  if (resolvedOutput === path.parse(resolvedOutput).root || resolvedOutput === path.resolve(ROOT_DIR)) throw new Error("静态输出目录不能是文件系统根目录或项目根目录");
  if (isWithin(resolvedDocs, resolvedOutput) || isWithin(resolvedOutput, resolvedDocs)) throw new Error("静态输出目录不能与文档目录相同或互相包含");
}

async function assertOutputIsNotSymlink(outputDir) {
  // 检查全部父目录，避免通过目录联接把产物写到未经核验的位置。
  let current = path.resolve(outputDir);
  while (true) {
    try {
      const stat = await fsp.lstat(current);
      if (stat.isSymbolicLink()) throw new Error("静态输出目录及其父目录不能是符号链接");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

async function assertManagedOutput(outputDir, { defaultDistDir = path.join(ROOT_DIR, "dist") } = {}) {
  let entries;
  try {
    entries = await fsp.readdir(outputDir);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  if (entries.length === 0) return true;
  try {
    const marker = JSON.parse(await fsp.readFile(path.join(outputDir, BUILD_MARKER_NAME), "utf8"));
    if (marker.generator === BUILD_MARKER.generator && marker.format === BUILD_MARKER.format) return true;
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  // 兼容开发服务首次启动在默认 dist/vendor 下生成的受控运行时缓存，不接受包含未知文件或子目录的目录。
  if (path.resolve(outputDir) === path.resolve(defaultDistDir) && entries.length === 1 && entries[0] === "vendor") {
    const vendorEntries = await fsp.readdir(path.join(outputDir, "vendor"), { withFileTypes: true });
    if (vendorEntries.length > 0 && vendorEntries.every((entry) => entry.isFile() && RUNTIME_VENDOR_CACHES.has(entry.name))) return true;
  }
  throw new Error(`输出目录不是 DocsKit 已登记的构建产物，拒绝覆盖：${outputDir}。请改用新的空目录。`);
}

async function removeTemporaryBuild(directory, parent) {
  const resolved = path.resolve(directory);
  if (path.dirname(resolved) !== path.resolve(parent) || !path.basename(resolved).startsWith(".docskit-")) {
    throw new Error("拒绝清理超出构建范围的目录");
  }
  await fsp.rm(resolved, { recursive: true, force: true });
}

async function replaceOutput(stagedDir, outputDir, options = {}) {
  const parent = path.dirname(outputDir);
  await assertOutputIsNotSymlink(outputDir);
  const hasPrevious = await assertManagedOutput(outputDir, options);
  let backupRoot;
  if (hasPrevious) {
    backupRoot = await fsp.mkdtemp(path.join(parent, ".docskit-backup-"));
    try {
      await fsp.rename(outputDir, path.join(backupRoot, "previous"));
    } catch (error) {
      await removeTemporaryBuild(backupRoot, parent);
      throw error;
    }
  }
  try {
    await fsp.rename(stagedDir, outputDir);
  } catch (error) {
    if (backupRoot) {
      try {
        await fsp.rename(path.join(backupRoot, "previous"), outputDir);
        await removeTemporaryBuild(backupRoot, parent);
      } catch (restoreError) {
        throw new Error(`产物切换失败且自动恢复失败，上一版保留在 ${backupRoot}：${restoreError.message}`, { cause: error });
      }
    }
    throw error;
  }
  if (backupRoot) {
    try { await removeTemporaryBuild(backupRoot, parent); }
    catch (error) { console.warn(`新产物已发布，旧产物清理失败，保留在 ${backupRoot}：${error.message}`); }
  }
}

function llmsDocument(config, documents, markdownUrls, documentUrls, siteUrl, full = false) {
  return renderLlms(documents, config, {
    full,
    markdownUrl: (document) => sitePageUrl(siteUrl, markdownUrls[document.path]),
    documentUrl: (document) => sitePageUrl(siteUrl, documentUrls[document.path])
  });
}

async function buildStaticSite(options = {}) {
  const { config, rawConfig, configSource, configPath, docsDir } = await loadBuildContext(options);
  const outputDir = path.resolve(resolveFromRoot(optionValue(options.outDir, optionValue(process.env.DOCS_OUT, path.join(ROOT_DIR, "dist")))));
  const configuredUrl = config.site.url ? new URL(config.site.url) : null;
  const base = normalizeBase(optionValue(options.base, optionValue(process.env.DOCS_BASE, configuredUrl?.pathname || "/")));
  const siteUrl = normalizeSiteUrl(optionValue(options.siteUrl, optionValue(process.env.SITE_URL, configuredUrl?.origin || "")));
  // 静态构建的 --site-url / SITE_URL 与 --base 覆盖后形成唯一有效的公开站点地址，贯穿预渲染与前端水合。
  const effectiveSiteUrl = siteUrl ? sitePageUrl(siteUrl, base) : "";
  const buildConfig = {
    ...config,
    site: {
      ...config.site,
      url: effectiveSiteUrl
    }
  };
  assertSafeOutput(outputDir, docsDir);
  await assertOutputIsNotSymlink(outputDir);

  const template = await fsp.readFile(PROJECT_TEMPLATE_PATH, "utf8");
  const scanned = await scanDocuments(docsDir, { maxBytes: config.limits.indexBytes, includeSnapshot: true });
  const { documents, directoryMetadata } = scanned;
  const headers = staticHeaders(documents, base);
  assertUniqueDocumentOutputs(documents);
  const checkResult = await checkContent({
    docsDir,
    configPath,
    config: rawConfig,
    configSource,
    useProvidedConfig: true,
    documents,
    directoryMetadata,
    snapshot: scanned.snapshot,
    contentBytes: scanned.contentBytes
  });
  assertContentValid(checkResult);
  const managedOptions = options.defaultDistDir ? { defaultDistDir: options.defaultDistDir } : {};
  await assertManagedOutput(outputDir, managedOptions);
  const tree = createTree(documents, buildConfig, directoryMetadata);
  const preferred = preferredDocument(documents, buildConfig, { tree, directoryMetadata });
  const documentUrls = Object.fromEntries(documents.map((document) => [document.path, publicPath(base, documentOutputPath(document.path))]));
  const markdownUrls = Object.fromEntries(documents.map((document) => [document.path, publicPath(base, `markdown/${document.path}`)]));
  const homePath = preferred ? preferred.path : "";
  const routeDocuments = {
    [publicPath(base, "")]: homePath,
    [publicPath(base, "index.html")]: homePath,
    ...Object.fromEntries(Object.entries(documentUrls).map(([documentPath, url]) => [url, documentPath]))
  };
  const links = {
    document: (documentPath, hashValue) => `${documentUrls[documentPath] || publicPath(base, documentOutputPath(documentPath))}${hashValue || ""}`,
    asset: (assetPath) => publicPath(base, `assets/${assetPath}`)
  };
  const assetUrl = (assetPath) => publicPath(base, `assets/${assetPath}`);
  const publicDocuments = new Map(documents.map((document) => [document.path, {
    ...publicDocument(document, buildConfig, { links }), markdownUrl: markdownUrls[document.path]
  }]));
  const summaries = documents.map((document) => documentSummary(document, buildConfig, base));
  const staticBuild = { base, documentUrls, routeDocuments, markdownUrls, llmsUrl: publicPath(base, "llms.txt"), llmsFullUrl: publicPath(base, "llms-full.txt") };
  const staticPageBuild = { base, bootstrapUrl: "bootstrap.json" };
  // 静态产物没有服务端转发能力，调试代理必须关闭，避免浏览器请求不存在的端点。
  const staticBootstrap = { staticBuild, config: publicConfig(buildConfig, { runtime: false }), tree, documents: summaries, defaultPath: homePath };
  const makeStaticData = (currentDocument) => ({
    staticBuild: staticPageBuild,
    defaultPath: homePath,
    currentPath: currentDocument ? currentDocument.path : "",
    currentDocument: currentDocument || null
  });
  const renderOptions = (currentDocument) => ({ links, assetUrl, staticData: makeStaticData(currentDocument) });
  const pageTemplate = rewriteTemplate(template, base);
  // 先在旁路目录完成全部文件，成功后再替换旧产物，避免部署目录出现半成品。
  await fsp.mkdir(path.dirname(outputDir), { recursive: true });
  const stagedDir = await fsp.mkdtemp(path.join(path.dirname(outputDir), ".docskit-build-"));

  try {
    await copyProjectRuntime(stagedDir);
    const copiedRootFiles = await copyPublicRootFiles(stagedDir);
    const copiedAssetsResult = await copyPublicAssets(docsDir, stagedDir);
    const copiedAssets = copiedAssetsResult.count;
    // 校验已复制静态资源与内容预检阶段看到的版本一致，避免构建中途资源变更导致产物不一致。
    if (checkResult.checkedAssets?.size) {
      for (const [assetPath, expectedStat] of checkResult.checkedAssets) {
        const copiedStat = copiedAssetsResult.copiedStats.get(assetPath);
        if (!copiedStat || copiedStat.size !== expectedStat.size || copiedStat.mtimeMs !== expectedStat.mtimeMs) {
          throw new Error(`静态构建期间资源发生变更或缺失，已中止发布并保留旧产物：${assetPath}`);
        }
      }
    }
    const extraOutputs = Array.from(copiedAssetsResult.copiedStats.keys(), (assetPath) => ({
      outputPath: `assets/${assetPath}`,
      source: `公开资源 ${assetPath}`
    }));
    assertUniqueDocumentOutputs(documents, extraOutputs);
    await writeText(path.join(stagedDir, "bootstrap.json"), JSON.stringify(staticBootstrap));
    for (const document of documents) {
      const documentData = publicDocuments.get(document.path);
      await writeText(path.join(stagedDir, "markdown", ...document.path.split("/")), exportMarkdown(document));
      await writeText(path.join(stagedDir, "data", "documents", `${document.path}.json`), JSON.stringify(documentData));
      const pagePath = documentOutputPath(document.path);
      await writeText(path.join(stagedDir, ...pagePath.split("/")), renderPage(pageTemplate, buildConfig, documentData, sitePageUrl(siteUrl, documentUrls[document.path]), renderOptions(documentData)));
    }
    const homepageData = preferred ? publicDocuments.get(preferred.path) : null;
    await writeText(path.join(stagedDir, "index.html"), renderPage(pageTemplate, buildConfig, homepageData, sitePageUrl(siteUrl, publicPath(base, "")), renderOptions(homepageData)));
    await writeText(path.join(stagedDir, "search-index.json"), JSON.stringify({ documents: documents.map((document) => searchIndexDocument(document, buildConfig, base)) }));
    await writeText(path.join(stagedDir, "robots.txt"), renderRobots(buildConfig, siteUrl, { sitemapUrl: siteUrl ? sitePageUrl(siteUrl, publicPath(base, "sitemap.xml")) : "" }));
    await writeText(path.join(stagedDir, "sitemap.xml"), renderSitemap(documents, siteUrl, {
      homeUrl: sitePageUrl(siteUrl, publicPath(base, "")),
      documentUrl: (document) => sitePageUrl(siteUrl, documentUrls[document.path])
    }));
    await writeText(path.join(stagedDir, "_headers"), headers);
    await writeText(path.join(stagedDir, "llms.txt"), llmsDocument(buildConfig, documents, markdownUrls, documentUrls, siteUrl));
    await writeText(path.join(stagedDir, "llms-full.txt"), llmsDocument(buildConfig, documents, markdownUrls, documentUrls, siteUrl, true));
    await writeText(path.join(stagedDir, BUILD_MARKER_NAME), JSON.stringify(BUILD_MARKER));
    await replaceOutput(stagedDir, outputDir, managedOptions);
    return { outputDir, docsDir, configPath, documents: documents.length, assets: copiedAssets + copiedRootFiles, base, siteUrl };
  } catch (error) {
    await removeTemporaryBuild(stagedDir, path.dirname(outputDir));
    throw error;
  }
}

module.exports = {
  CLIENT_FILES,
  RESERVED_STATIC_FILES,
  STATIC_HEADERS,
  parseBuildArgs,
  buildHelp,
  normalizeBase,
  normalizeSiteUrl,
  documentOutputPath,
  assertUniqueDocumentOutputs,
  publicPath,
  rewriteTemplate,
  buildStaticSite
};
