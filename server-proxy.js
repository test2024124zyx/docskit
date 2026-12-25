"use strict";

const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns/promises");
const net = require("node:net");
const { URL } = require("node:url");
const assets = require("./server-assets");

const MAX_PROXY_HEADERS = 64;
const MAX_PROXY_HEADER_BYTES = 16 * 1024;
const PROXY_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
// 逐跳头、浏览器凭据和代理自身的控制头既不转发给目标，也不回传给浏览器。
const REQUEST_BLOCKED_HEADERS = new Set([
  "host", "cookie", "content-length", "connection", "keep-alive", "proxy-authenticate",
  "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding",
  "upgrade", "expect"
]);
const RESPONSE_BLOCKED_HEADERS = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
  "te", "trailer", "transfer-encoding", "upgrade", "set-cookie", "set-cookie2",
  "content-length", "content-security-policy", "x-frame-options", "strict-transport-security"
]);
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// 代理不跟随重定向：3xx 会让浏览器得到不可读的 opaque 响应，因此转为明确错误。
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

// 代理错误统一通过状态码和可公开的中文消息返回，不泄露目标连接细节。
function proxyHttpError(statusCode, publicMessage, cause) {
  const error = new Error(publicMessage, cause ? { cause } : undefined);
  error.statusCode = statusCode;
  error.publicMessage = publicMessage;
  return error;
}

// 默认拒绝私网、回环、链路本地以及转换/隧道/组播地址，避免代理成为内网探测入口。
function createAddressGuard(allowPrivateNetworks) {
  const alwaysBlocked = new net.BlockList();
  const privateRanges = new net.BlockList();
  const add = (list, address, prefix, type) => list.addSubnet(address, prefix, type);
  for (const [address, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
    ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
    ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
    ["203.0.113.0", 24]
  ]) add(privateRanges, address, prefix, "ipv4");
  for (const [address, prefix] of [["224.0.0.0", 4], ["240.0.0.0", 4], ["255.255.255.255", 32]]) {
    add(alwaysBlocked, address, prefix, "ipv4");
  }
  // IPv4-mapped IPv6 由 BlockList 自动按 IPv4 规则检查。
  for (const [address, prefix] of [["::1", 128], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10]]) {
    add(privateRanges, address, prefix, "ipv6");
  }
  for (const [address, prefix] of [
    ["::", 128], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32],
    ["2001::", 32], ["2002::", 16], ["ff00::", 8]
  ]) add(alwaysBlocked, address, prefix, "ipv6");
  return (address) => {
    const family = net.isIP(address);
    if (family === 4) return alwaysBlocked.check(address, "ipv4") || (!allowPrivateNetworks && privateRanges.check(address, "ipv4"));
    if (family === 6) return alwaysBlocked.check(address, "ipv6") || (!allowPrivateNetworks && privateRanges.check(address, "ipv6"));
    return true;
  };
}

function normalizeHostname(hostname) {
  // WHATWG URL 对 IPv6 返回带方括号的主机名，解析与 SNI 需要去掉方括号。
  return String(hostname || "").replace(/^\[|\]$/g, "");
}

function proxyAbortedError() {
  const error = proxyHttpError(499, "代理请求已取消");
  error.aborted = true;
  return error;
}

async function resolveTargetAddress(hostname, allowPrivateNetworks, options = {}) {
  const lookup = typeof options.lookup === "function" ? options.lookup : dns.lookup;
  const timeoutMs = options.timeoutMs;
  const signal = options.signal;
  if (signal?.aborted) throw proxyAbortedError();
  if (Number.isFinite(timeoutMs) && timeoutMs <= 0) throw proxyHttpError(504, "目标 API 响应超时");
  const guard = createAddressGuard(allowPrivateNetworks);
  let entries;
  if (net.isIP(hostname)) entries = [{ address: hostname }];
  else {
    const lookupPromise = Promise.resolve().then(() => lookup(hostname, { all: true, verbatim: true }));
    // 迟到的解析失败不再触发未处理拒绝。
    lookupPromise.catch(() => {});
    let timer = null;
    let onAbort = null;
    try {
      entries = await new Promise((resolve, reject) => {
        let settled = false;
        const done = (callback, value) => {
          if (settled) return;
          settled = true;
          callback(value);
        };
        if (signal) {
          onAbort = () => done(reject, proxyAbortedError());
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
        }
        if (Number.isFinite(timeoutMs)) {
          timer = setTimeout(() => done(reject, proxyHttpError(504, "目标 API 响应超时")), Math.max(0, timeoutMs));
        }
        lookupPromise.then(
          (resolved) => done(resolve, resolved),
          (error) => done(reject, proxyHttpError(502, "无法解析目标 API 主机名", error))
        );
      });
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  }
  if (signal?.aborted) throw proxyAbortedError();
  if (!Array.isArray(entries) || !entries.length) throw proxyHttpError(502, "无法解析目标 API 主机名");
  // 任一解析结果落在受限范围即拒绝，连接阶段只使用已通过检查的地址。
  for (const entry of entries) {
    if (guard(entry.address)) throw proxyHttpError(403, "代理目标地址属于受限制的网络范围");
  }
  return entries[0].address;
}

function decodeTargetHeaders(raw) {
  if (raw === undefined) return [];
  if (typeof raw !== "string" || raw.length > MAX_PROXY_HEADER_BYTES) throw proxyHttpError(400, "目标请求头缺失或过大");
  let entries;
  try { entries = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")); }
  catch { throw proxyHttpError(400, "目标请求头编码无效"); }
  if (!Array.isArray(entries) || entries.length > MAX_PROXY_HEADERS) throw proxyHttpError(400, "目标请求头数量异常");
  const headers = [];
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) throw proxyHttpError(400, "目标请求头格式无效");
    const [name, value] = entry;
    if (typeof name !== "string" || !HEADER_NAME.test(name)) throw proxyHttpError(400, "目标请求头名称无效");
    if (typeof value !== "string" || /[\r\n]/.test(value)) throw proxyHttpError(400, "目标请求头值无效");
    const lower = name.toLowerCase();
    if (REQUEST_BLOCKED_HEADERS.has(lower) || lower.startsWith("x-docskit-")) continue;
    headers.push([name, value]);
  }
  return headers;
}

function parseProxyRequest(request) {
  if (request.method !== "POST") throw proxyHttpError(405, "代理端点只接受 POST 请求");
  const rawUrl = request.headers["x-docskit-target-url"];
  if (typeof rawUrl !== "string" || !rawUrl) throw proxyHttpError(400, "缺少代理目标地址");
  let url;
  try { url = new URL(rawUrl); }
  catch { throw proxyHttpError(400, "代理目标地址无效"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw proxyHttpError(400, "代理只支持 HTTP 和 HTTPS 目标");
  if (url.username || url.password) throw proxyHttpError(400, "代理目标地址不能包含用户名或密码");
  if (url.hash) throw proxyHttpError(400, "代理目标地址不能包含锚点");
  if (!url.hostname) throw proxyHttpError(400, "代理目标地址缺少主机名");
  const method = String(request.headers["x-docskit-target-method"] || "GET").toUpperCase();
  if (!PROXY_METHODS.has(method)) throw proxyHttpError(400, "不支持的代理请求方法");
  return { url, method, headers: decodeTargetHeaders(request.headers["x-docskit-target-headers"]) };
}

function assertAllowedTarget(url, allowedOrigins, siteOrigin) {
  if (siteOrigin && url.origin === siteOrigin) throw proxyHttpError(403, "代理目标不能是文档站自身");
  if (!allowedOrigins.has(url.origin)) throw proxyHttpError(403, "此 API 来源未在合同或代理白名单中声明");
}

function filterResponseHeaders(headers) {
  const filtered = {};
  for (const [name, value] of Object.entries(headers || {})) {
    const lower = name.toLowerCase();
    if (RESPONSE_BLOCKED_HEADERS.has(lower) || lower.startsWith("x-docskit-")) continue;
    filtered[name] = value;
  }
  return filtered;
}

// 浏览器主动发起的代理请求必须来自文档站同源页面；命令行等非浏览器客户端没有 Origin。
function assertSameOriginRequest(request, siteOrigin) {
  const origin = request.headers.origin;
  if (origin !== undefined && (!siteOrigin || origin === "null" || origin !== siteOrigin)) {
    throw proxyHttpError(403, "代理请求必须来自文档站同源页面");
  }
  if (request.headers["sec-fetch-site"] === "cross-site") {
    throw proxyHttpError(403, "代理请求不支持跨站来源");
  }
}

function writeProxyError(response, status, message) {
  const body = JSON.stringify({ error: message });
  response.writeHead(status, {
    ...assets.responseHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Docskit-Proxy-Error": "1",
    "Connection": "close"
  });
  // 请求体可能尚未读完，Connection: close 让 Node 在响应结束后关闭连接。
  response.end(body);
}

function forwardToTarget(request, response, target, address, settings) {
  return new Promise((resolve, reject) => {
    if (request.aborted || response.destroyed) {
      resolve();
      return;
    }
    const timeoutMs = Math.max(1, Number(settings.timeoutMs) || 1);
    const secure = target.url.protocol === "https:";
    const transport = secure ? https : http;
    const port = Number(target.url.port || (secure ? 443 : 80));
    const headerObject = Object.fromEntries(target.headers);
    let upstream;
    let finished = false;
    let timedOut = false;

    const onRequestAborted = () => {
      upstream?.destroy();
      finish(null);
    };
    const onRequestError = () => {
      upstream?.destroy();
      finish(proxyHttpError(400, "读取请求体失败"));
    };
    const onResponseClose = () => {
      if (!response.writableEnded) {
        upstream?.destroy();
        finish(null);
      }
    };
    let received = 0;
    const onRequestData = (chunk) => {
      received += chunk.length;
      if (received > settings.maxRequestBytes) {
        upstream?.destroy();
        finish(proxyHttpError(413, "请求体超过代理大小限制"));
      }
    };

    const finish = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      request.off("aborted", onRequestAborted);
      request.off("error", onRequestError);
      request.off("data", onRequestData);
      response.off("close", onResponseClose);
      if (error) {
        if (upstream) request.unpipe(upstream);
        if (response.headersSent) response.destroy();
        reject(error);
      } else resolve();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      upstream?.destroy();
      finish(proxyHttpError(504, "目标 API 响应超时"));
    }, timeoutMs);

    try {
      upstream = transport.request({
        host: address,
        port,
        method: target.method,
        path: `${target.url.pathname}${target.url.search}`,
        servername: secure ? normalizeHostname(target.url.hostname) : undefined,
        headers: { Host: target.url.host, "Accept-Encoding": "identity", ...headerObject },
        timeout: timeoutMs
      });
    } catch (error) {
      clearTimeout(timer);
      reject(proxyHttpError(502, "无法连接目标 API", error));
      return;
    }

    upstream.on("timeout", () => {
      timedOut = true;
      upstream.destroy();
    });
    upstream.on("error", (error) => {
      finish(proxyHttpError(timedOut ? 504 : 502, timedOut ? "目标 API 响应超时" : "无法连接目标 API", error));
    });
    upstream.on("response", (upstreamResponse) => {
      if (REDIRECT_STATUS.has(upstreamResponse.statusCode)) {
        upstreamResponse.resume();
        finish(proxyHttpError(502, `目标 API 返回了重定向（${upstreamResponse.statusCode}），代理不跟随重定向，请直接填写最终接口地址`));
        return;
      }
      let sent = 0;
      try {
        response.writeHead(upstreamResponse.statusCode || 502, {
          ...filterResponseHeaders(upstreamResponse.headers),
          "Cache-Control": "no-store"
        });
      } catch (error) {
        upstreamResponse.destroy();
        finish(proxyHttpError(502, "目标 API 返回了无法转发的响应", error));
        return;
      }
      upstreamResponse.on("data", (chunk) => {
        sent += chunk.length;
        if (sent > settings.maxResponseBytes) {
          upstreamResponse.destroy();
          response.destroy();
          finish(null);
        }
      });
      upstreamResponse.on("error", () => {
        if (!response.writableEnded) response.destroy();
        finish(null);
      });
      upstreamResponse.on("end", () => finish(null));
      upstreamResponse.pipe(response);
    });

    request.on("aborted", onRequestAborted);
    request.on("error", onRequestError);
    response.on("close", onResponseClose);
    request.on("data", onRequestData);
    request.pipe(upstream);
  });
}

let activeProxies = 0;

async function handleProxyRequest(request, response, { settings, allowedOrigins, siteOrigin, lookup, now }) {
  try {
    const target = parseProxyRequest(request);
    assertSameOriginRequest(request, siteOrigin);
    assertAllowedTarget(target.url, allowedOrigins, siteOrigin);
    const declaredLength = Number(request.headers["content-length"] || 0);
    if (Number.isFinite(declaredLength) && declaredLength > settings.maxRequestBytes) {
      throw proxyHttpError(413, "请求体超过代理大小限制");
    }
    if (activeProxies >= settings.maxConcurrent) throw proxyHttpError(503, "代理并发已满，请稍后重试");
    // 并发名额与端到端超时共同覆盖 DNS 解析和整个转发周期，避免解析挂起绕过超时或并发限制。
    const getNow = typeof now === "function" ? now : Date.now;
    const deadline = getNow() + settings.timeoutMs;
    const abortController = new AbortController();
    const onAborted = () => abortController.abort();
    const onRequestClose = () => { if (!request.complete) abortController.abort(); };
    const onResponseClose = () => { if (!response.writableEnded) abortController.abort(); };
    if (request.aborted || response.destroyed) abortController.abort();
    request.once("aborted", onAborted);
    request.once("close", onRequestClose);
    response.once("close", onResponseClose);
    activeProxies += 1;
    try {
      const resolveBudget = deadline - getNow();
      const address = await resolveTargetAddress(normalizeHostname(target.url.hostname), settings.allowPrivateNetworks, {
        lookup,
        timeoutMs: resolveBudget,
        signal: abortController.signal
      });
      if (abortController.signal.aborted || request.aborted || response.destroyed) return;
      const forwardBudget = deadline - getNow();
      if (forwardBudget <= 0) throw proxyHttpError(504, "目标 API 响应超时");
      await forwardToTarget(request, response, target, address, { ...settings, timeoutMs: forwardBudget });
    } finally {
      activeProxies -= 1;
      request.off("aborted", onAborted);
      request.off("close", onRequestClose);
      response.off("close", onResponseClose);
    }
  } catch (error) {
    if (error?.aborted || response.destroyed || response.writableEnded) return;
    if (response.headersSent) {
      response.destroy();
      return;
    }
    const status = Number.isInteger(error.statusCode) ? error.statusCode : 502;
    writeProxyError(response, status, error.publicMessage || "代理请求失败");
  }
}

module.exports = {
  handleProxyRequest,
  resolveTargetAddress,
  createAddressGuard,
  assertSameOriginRequest,
  getActiveProxyCount: () => activeProxies,
  MAX_PROXY_HEADERS,
  MAX_PROXY_HEADER_BYTES
};
