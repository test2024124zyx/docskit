"use strict";

const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { createHash } = require("node:crypto");
const { pipeline } = require("node:stream/promises");
const { classifyAsset, fileNameFromPath, mediaMimeType, MEDIA_MIME_TYPES } = require("./media-types");
const {
  CONFIG_FILE_NAME,
  PUBLIC_ASSET_EXTENSIONS,
  MAX_ASSET_BYTES,
  MAX_MEDIA_BYTES,
  MAX_DOWNLOAD_BYTES,
  normalizeRelative
} = require("./server-config");
const { createHttpError } = require("./server-filesystem");

const MIME_TYPES = {
  ".7z": "application/x-7z-compressed",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".css": "text/css; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".epub": "application/epub+zip",
  ".gif": "image/gif",
  ".gz": "application/gzip",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".png": "image/png",
  ".rar": "application/vnd.rar",
  ".rtf": "application/rtf",
  ".svg": "image/svg+xml",
  ".tar": "application/x-tar",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xml": "application/xml",
  ".zip": "application/zip",
  ...MEDIA_MIME_TYPES
};

// SVG 仍作为图片直接提供，但禁止脚本、对象和外部资源，降低不可信 SVG 的存储型 XSS 风险。
const SVG_ASSET_CONTENT_SECURITY_POLICY = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'none'; object-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src data:; sandbox";
const SWAGGER_UI_FILES = Object.freeze(["swagger-ui-bundle.js", "swagger-ui.css", "oauth2-redirect.html", "oauth2-redirect.js"]);
// 小于等于 512 KiB 的文件直接按内容计算 SHA-256 强 ETag（不依赖 mtime/ctime）；
// 512 KiB 至 4 MiB 的文件分块计算内容摘要并按完整 stat 签名做有界缓存；
// 超过 4 MiB 的大媒体不逐次全量摘要，改用弱 ETag，保守避免强 If-Range 拼接错版本。
const DIRECT_HASH_MAX_BYTES = 512 * 1024;
const STRONG_ETAG_MAX_BYTES = 4 * 1024 * 1024;
const STRONG_ETAG_CACHE_MAX_ENTRIES = 128;
const HASH_CHUNK_BYTES = 64 * 1024;
const strongEtagCache = new Map();

function vendorResourcePath(pathname) {
  if (pathname === "/vendor/highlight.min.js") return "dist/vendor/highlight.min.js";
  if (pathname === "/vendor/api-renderer.js") return "dist/vendor/api-renderer.js";
  if (pathname === "/vendor/mermaid.min.js") return "node_modules/mermaid/dist/mermaid.min.js";
  const swaggerFile = pathname.startsWith("/vendor/") ? pathname.slice("/vendor/".length) : "";
  if (SWAGGER_UI_FILES.includes(swaggerFile)) return `node_modules/swagger-ui-dist/${swaggerFile}`;
  if (pathname.startsWith("/vendor/katex/")) {
    let relative;
    try { relative = decodeURIComponent(pathname.slice("/vendor/katex/".length)); } catch (error) { return ""; }
    if (!relative || relative.split(/[\\/]/).some((segment) => ["", ".", ".."].includes(segment))) return "";
    return `node_modules/katex/dist/${relative}`;
  }
  return "";
}

function isHiddenPath(relativePath) {
  return normalizeRelative(relativePath).split("/").some((segment) => segment.startsWith("."));
}

function isSensitiveAssetName(relativePath) {
  const basename = path.posix.basename(normalizeRelative(relativePath)).toLowerCase();
  return basename === CONFIG_FILE_NAME || basename === "package.json" || basename === "package-lock.json" || basename.startsWith(".env") || /(?:~|\.bak|\.backup|\.old|\.orig|\.swp)$/i.test(basename);
}

function isPublicAssetPath(relativePath) {
  const normalized = normalizeRelative(relativePath);
  if (!normalized || isHiddenPath(normalized) || isSensitiveAssetName(normalized)) return false;
  return PUBLIC_ASSET_EXTENSIONS.has(path.posix.extname(normalized).toLowerCase());
}

function contentSecurityPolicy(connectSources = []) {
  // 设置面板的版本检查需要访问 GitHub API；固定加入并去重，其他来源仍由合同白名单决定。
  const sources = [...new Set(["'self'", ...connectSources, "https://api.github.com"])];
  return `default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; img-src 'self' https: data: blob:; media-src 'self' https: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; script-src 'self'; connect-src ${sources.join(" ")}`;
}

function responseHeaders(headers = {}) {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "SAMEORIGIN",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": contentSecurityPolicy(),
    ...headers
  };
}

function parseByteRange(value, size) {
  if (!value) return null;
  const match = String(value).trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match || size <= 0 || (!match[1] && !match[2])) return { invalid: true };
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  let end = match[1] && match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) return { invalid: true };
  end = Math.min(end, size - 1);
  return { start, end };
}

function contentDisposition(filename, disposition) {
  if (!disposition) return "";
  const safeName = fileNameFromPath(filename);
  const fallback = safeName.replace(/[^\x20-\x7E]/g, "_").replace(/["\\/]/g, "_") || "download";
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`;
}

async function hashFileContent(filePath, size) {
  const hash = createHash("sha256");
  if (size <= HASH_CHUNK_BYTES) {
    hash.update(await fsp.readFile(filePath));
    return hash.digest("hex");
  }
  const handle = await fsp.open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(HASH_CHUNK_BYTES, size - offset), offset);
      if (bytesRead <= 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

async function computeFileEtag(filePath, stat, options = {}) {
  const strongLimit = Number.isFinite(options.strongEtagMaxBytes) ? options.strongEtagMaxBytes : STRONG_ETAG_MAX_BYTES;
  if (stat.size > strongLimit) {
    return `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  }
  if (stat.size <= DIRECT_HASH_MAX_BYTES) {
    const digest = await hashFileContent(filePath, stat.size);
    return `"${digest.slice(0, 32)}-${stat.size.toString(16)}"`;
  }
  const cacheKey = `${path.resolve(filePath)}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  if (strongEtagCache.has(cacheKey)) {
    const cached = strongEtagCache.get(cacheKey);
    strongEtagCache.delete(cacheKey);
    strongEtagCache.set(cacheKey, cached);
    return cached;
  }
  const digest = await hashFileContent(filePath, stat.size);
  const etag = `"${digest.slice(0, 32)}-${stat.size.toString(16)}"`;
  strongEtagCache.set(cacheKey, etag);
  if (strongEtagCache.size > STRONG_ETAG_CACHE_MAX_ENTRIES) {
    strongEtagCache.delete(strongEtagCache.keys().next().value);
  }
  return etag;
}

function normalizeWeakTag(tag) {
  const trimmed = String(tag || "").trim();
  if (!trimmed) return null;
  const opaque = trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed;
  if (opaque.length < 2 || !opaque.startsWith('"') || !opaque.endsWith('"')) return null;
  return opaque;
}

// RFC 9110 §13.1.2 / §8.8.3：支持通配符 *、带引号逗号的实体标记列表及弱比较。
function parseIfNoneMatch(headerValue) {
  if (headerValue === undefined || headerValue === null) return null;
  const raw = (Array.isArray(headerValue) ? headerValue.join(",") : String(headerValue)).trim();
  if (!raw) return null;
  if (raw === "*") return { wildcard: true, tags: [] };
  const tags = [];
  let index = 0;
  while (index < raw.length) {
    while (index < raw.length && (raw[index] === " " || raw[index] === "\t" || raw[index] === ",")) index += 1;
    if (index >= raw.length) break;
    if (raw.startsWith("W/", index)) index += 2;
    if (raw[index] !== '"') {
      const nextComma = raw.indexOf(",", index);
      if (nextComma < 0) break;
      index = nextComma + 1;
      continue;
    }
    const closing = raw.indexOf('"', index + 1);
    if (closing < 0) break;
    const opaque = raw.slice(index, closing + 1);
    index = closing + 1;
    while (index < raw.length && (raw[index] === " " || raw[index] === "\t")) index += 1;
    if (index < raw.length && raw[index] !== ",") {
      const nextComma = raw.indexOf(",", index);
      if (nextComma < 0) break;
      index = nextComma + 1;
      continue;
    }
    tags.push(opaque);
    if (raw[index] === ",") index += 1;
  }
  return { wildcard: false, tags };
}

function ifNoneMatchMatches(headerValue, currentEtag) {
  const currentOpaque = normalizeWeakTag(currentEtag);
  if (!currentOpaque) return false;
  const parsed = parseIfNoneMatch(headerValue);
  if (!parsed) return false;
  if (parsed.wildcard) return true;
  return parsed.tags.includes(currentOpaque);
}

function rangeValidatorMatches(value, etag, modifiedAt, nowMs = Date.now()) {
  if (!value) return true;
  const trimmed = String(value).trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('"')) {
    return Boolean(etag) && !String(etag).startsWith("W/") && trimmed === etag;
  }
  if (trimmed.startsWith("W/")) return false;
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp) || !Number.isFinite(modifiedAt)) return false;
  // RFC 9110 §13.1.5 / §8.8.2.2：日期型 If-Range 需要与 Last-Modified 秒级精确一致，
  // 且与响应生成时间至少相差 1 秒，才能作为强验证器放行分片续传。
  const modifiedSec = Math.floor(modifiedAt / 1000);
  const requestedSec = Math.floor(timestamp / 1000);
  const responseSec = Math.floor(nowMs / 1000);
  return modifiedSec === requestedSec && (responseSec - modifiedSec) >= 1;
}

async function sendFile(response, filePath, options = {}) {
  let stat;
  try {
    stat = await fsp.lstat(filePath);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") throw createHttpError(404, "资源不存在", error);
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw createHttpError(404, "资源不存在");
  if (Number.isFinite(options.maxBytes) && stat.size > options.maxBytes) throw createHttpError(413, "资源过大");
  const type = MIME_TYPES[path.extname(filePath).toLowerCase()] || mediaMimeType(filePath) || "application/octet-stream";
  const isSvg = path.extname(filePath).toLowerCase() === ".svg";
  const etag = await computeFileEtag(filePath, stat, options);
  const requestHeaders = options.request?.headers || {};
  const method = String(options.request?.method || "GET").toUpperCase();
  const isGet = method === "GET";
  const isHead = method === "HEAD";
  const nowMs = typeof options.now === "function" ? options.now() : Date.now();
  // RFC 9110 §14.2：Range / If-Range 仅作用于 GET，HEAD 忽略范围请求并返回完整资源元信息。
  const range = isGet && rangeValidatorMatches(requestHeaders["if-range"], etag, stat.mtimeMs, nowMs)
    ? parseByteRange(requestHeaders.range, stat.size) : null;
  const headers = responseHeaders({
    "Content-Type": type,
    "Cache-Control": options.cacheControl || "no-cache, must-revalidate",
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    ETag: etag,
    "Last-Modified": stat.mtime.toUTCString(),
    ...(isSvg ? { "Content-Security-Policy": SVG_ASSET_CONTENT_SECURITY_POLICY, "Content-Disposition": "inline" } : {}),
    ...(options.contentDisposition ? { "Content-Disposition": contentDisposition(filePath, options.contentDisposition) } : {})
  });
  const ifNoneMatch = requestHeaders["if-none-match"];
  const hasIfNoneMatch = Array.isArray(ifNoneMatch) ? ifNoneMatch.length > 0 : Boolean(String(ifNoneMatch || "").trim());
  const modifiedSince = Date.parse(requestHeaders["if-modified-since"] || "");
  if ((isGet || isHead) && (
    (hasIfNoneMatch && ifNoneMatchMatches(ifNoneMatch, etag))
    || (!hasIfNoneMatch && Number.isFinite(modifiedSince) && Math.floor(stat.mtimeMs / 1000) <= Math.floor(modifiedSince / 1000))
  )) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  if (range?.invalid) {
    response.writeHead(416, { ...headers, "Content-Range": `bytes */${stat.size}`, "Content-Length": 0 });
    response.end();
    return;
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? Math.max(0, stat.size - 1);
  const status = range ? 206 : 200;
  const responseHeadersValue = range
    ? { ...headers, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${stat.size}` }
    : headers;
  response.writeHead(status, responseHeadersValue);
  if (isHead) {
    response.end();
    return;
  }
  if (stat.size === 0) {
    response.end();
    return;
  }
  // pipeline 在客户端中断时销毁源流并关闭文件描述符，避免请求永久悬挂。
  if (response.destroyed) return;
  try {
    await pipeline(fs.createReadStream(filePath, { start, end }), response);
  } catch (error) {
    // 正常取消下载不应被记录为服务器故障；磁盘读取等其他错误仍向上传递。
    if (response.destroyed && ["ERR_STREAM_PREMATURE_CLOSE", "ECONNRESET"].includes(error.code)) return;
    throw error;
  }
}

function assetMaxBytes(relativePath) {
  const kind = classifyAsset(relativePath);
  if (kind === "video" || kind === "audio") return MAX_MEDIA_BYTES;
  if (kind === "download") return MAX_DOWNLOAD_BYTES;
  return MAX_ASSET_BYTES;
}

module.exports = {
  SWAGGER_UI_FILES,
  STRONG_ETAG_MAX_BYTES,
  vendorResourcePath,
  isPublicAssetPath,
  responseHeaders,
  contentSecurityPolicy,
  contentDisposition,
  parseByteRange,
  parseIfNoneMatch,
  ifNoneMatchMatches,
  rangeValidatorMatches,
  sendFile,
  assetMaxBytes
};
