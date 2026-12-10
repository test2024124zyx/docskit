"use strict";

const { createHash } = require("node:crypto");
const zlib = require("node:zlib");

// 小于该阈值的响应压缩收益不足以抵消 CPU 与缓存开销；超大响应避免同步压缩阻塞事件循环。
const MIN_COMPRESS_BYTES = 1024;
const MAX_COMPRESS_BYTES = 8 * 1024 * 1024;
// 压缩结果按内容 ETag 缓存，避免重复压缩同一份 bootstrap 或页面。
const COMPRESSION_CACHE_BYTES = 8 * 1024 * 1024;
const COMPRESSION_CACHE_ENTRIES = 128;
const GZIP_LEVEL = 6;
const BROTLI_QUALITY = 5;

const cache = new Map();
let cachedBytes = 0;

function isCompressibleType(contentType) {
  const type = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (!type) return false;
  return type.startsWith("text/")
    || type === "image/svg+xml"
    || /(?:json|xml|javascript)$/.test(type);
}

function parseAcceptEncoding(value) {
  const qualities = new Map();
  for (const part of String(value || "").split(",")) {
    const [rawName, ...parameters] = part.trim().toLowerCase().split(";");
    const name = rawName?.trim();
    if (!name) continue;
    let quality = 1;
    for (const parameter of parameters) {
      const [rawKey, rawValue] = parameter.split("=");
      if (rawKey?.trim() !== "q") continue;
      const parsed = Number.parseFloat(rawValue);
      quality = Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : 0;
    }
    // 同一编码重复声明时取最高 q 值，避免顺序影响结果。
    qualities.set(name, Math.max(qualities.get(name) ?? 0, quality));
  }
  return qualities;
}

function selectEncoding(value, contentType) {
  if (!isCompressibleType(contentType)) return "";
  const qualities = parseAcceptEncoding(value);
  const wildcard = qualities.get("*") ?? 0;
  const gzip = qualities.has("gzip") ? qualities.get("gzip") : wildcard;
  const brotli = qualities.has("br") ? qualities.get("br") : wildcard;
  if (gzip <= 0 && brotli <= 0) return "";
  // Brotli 在文本响应上体积更小；质量相同时优先选择。
  return brotli >= gzip ? "br" : "gzip";
}

function variantEtag(etag, encoding) {
  const value = String(etag || "");
  if (!value || !encoding) return value;
  const quoted = value.endsWith('"');
  const body = quoted ? value.slice(0, -1) : value;
  return `${body}-${encoding}${quoted ? '"' : ""}`;
}

function varyValue(existing) {
  const values = String(existing || "").split(",").map((value) => value.trim()).filter(Boolean);
  if (!values.some((value) => value.toLowerCase() === "accept-encoding")) values.push("Accept-Encoding");
  return values.join(", ");
}

function compressBuffer(buffer, encoding) {
  if (encoding === "br") {
    return zlib.brotliCompressSync(buffer, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } });
  }
  return zlib.gzipSync(buffer, { level: GZIP_LEVEL });
}

function cacheEncoded(contentKey, encoding, encoded) {
  const key = `${contentKey}\0${encoding}`;
  const previous = cache.get(key);
  if (previous) cachedBytes -= previous.length;
  cache.delete(key);
  cache.set(key, encoded);
  cachedBytes += encoded.length;
  while (cache.size > COMPRESSION_CACHE_ENTRIES || cachedBytes > COMPRESSION_CACHE_BYTES) {
    const oldestKey = cache.keys().next().value;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    cachedBytes -= oldest.length;
  }
}

function encodeBody(body, encoding) {
  if (!encoding) return null;
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  if (raw.length < MIN_COMPRESS_BYTES || raw.length > MAX_COMPRESS_BYTES) return null;
  // 用内容摘要而不是短 ETag 作为缓存键，避免哈希碰撞把另一份正文的压缩结果返回给客户端。
  const contentKey = createHash("sha256").update(raw).digest("base64");
  const key = `${contentKey}\0${encoding}`;
  const cached = cache.get(key);
  if (cached) {
    // 命中后移到队尾，近似 LRU，减少热点内容被大批页面挤出。
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  let encoded;
  try {
    encoded = compressBuffer(raw, encoding);
  } catch {
    // 压缩失败时回退为未压缩响应，不能影响页面可用性。
    return null;
  }
  cacheEncoded(contentKey, encoding, encoded);
  return encoded;
}

function clearCache() {
  cache.clear();
  cachedBytes = 0;
}

module.exports = {
  MIN_COMPRESS_BYTES,
  isCompressibleType,
  selectEncoding,
  variantEtag,
  varyValue,
  encodeBody,
  clearCache
};
