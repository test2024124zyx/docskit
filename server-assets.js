"use strict";

const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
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

function rangeValidatorMatches(value, etag, modifiedAt) {
  if (!value) return true;
  if (value.startsWith('"')) return value === etag;
  if (value.startsWith("W/")) return false;
  const timestamp = Date.parse(value);
  // HTTP 日期精确到秒，与响应的 Last-Modified 保持一致。
  return Number.isFinite(timestamp) && Math.floor(modifiedAt / 1000) <= Math.floor(timestamp / 1000);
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
  const etag = `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const requestHeaders = options.request?.headers || {};
  const range = rangeValidatorMatches(requestHeaders["if-range"], etag, stat.mtimeMs)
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
  const modifiedSince = Date.parse(options.request?.headers?.["if-modified-since"] || "");
  if (options.request?.headers?.["if-none-match"] === etag || (!options.request?.headers?.["if-none-match"] && Number.isFinite(modifiedSince) && stat.mtimeMs <= modifiedSince + 1000)) {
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
  if (options.request?.method === "HEAD") {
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
  vendorResourcePath,
  isPublicAssetPath,
  responseHeaders,
  contentSecurityPolicy,
  contentDisposition,
  parseByteRange,
  rangeValidatorMatches,
  sendFile,
  assetMaxBytes
};
