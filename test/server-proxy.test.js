"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");

const { createServer, mergeConfig } = require("../server");
const { createAddressGuard } = require("../server-proxy");

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function startUpstream(handler) {
  const server = http.createServer(handler);
  const port = await listen(server);
  return { server, port, origin: `http://127.0.0.1:${port}` };
}

async function startProxy(proxyOptions) {
  // 测试直接注入配置与索引，避免依赖真实文档目录；连接来源只来自显式白名单。
  const server = createServer({
    loadConfig: async () => ({
      config: mergeConfig({ api: { proxy: proxyOptions } }),
      docsDir: "docs",
      configStatus: { status: "ready" }
    }),
    getDocumentIndex: async () => ({ documents: [], connectSources: [] })
  });
  const port = await listen(server);
  return { server, port, baseUrl: `http://127.0.0.1:${port}` };
}

function proxyHeaders(targetUrl, { method = "GET", headers } = {}) {
  const result = {
    "Content-Type": "application/octet-stream",
    "X-Docskit-Target-Url": targetUrl,
    "X-Docskit-Target-Method": method
  };
  if (headers) result["X-Docskit-Target-Headers"] = Buffer.from(JSON.stringify(headers)).toString("base64url");
  return result;
}

function callProxy(baseUrl, targetUrl, options = {}) {
  return fetch(`${baseUrl}/api/proxy`, {
    method: "POST",
    headers: { ...proxyHeaders(targetUrl, options), ...(options.extraHeaders || {}) },
    body: options.body
  });
}

function echoHandler(request, response) {
  let body = "";
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", () => {
    if (request.url === "/redirect") {
      response.writeHead(302, { Location: "/final" });
      response.end();
      return;
    }
    if (request.url === "/set-cookie") {
      response.setHeader("Set-Cookie", "session=secret");
      response.end("ok");
      return;
    }
    if (request.url === "/spoof-proxy-error") {
      response.setHeader("X-Docskit-Proxy-Error", "1");
      response.end("spoofed");
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ method: request.method, url: request.url, headers: request.headers, body }));
  });
}

test("代理配置归一化与受限地址判断", () => {
  const defaults = mergeConfig({});
  assert.equal(defaults.api.proxy.enabled, true);
  assert.deepEqual(defaults.api.proxy.allow, []);
  assert.equal(defaults.api.proxy.allowPrivateNetworks, false);
  assert.equal(defaults.api.proxy.timeoutMs, 30000);
  assert.equal(defaults.api.proxy.maxRequestBytes, 10485760);
  assert.equal(defaults.api.proxy.maxResponseBytes, 20971520);
  assert.throws(() => mergeConfig({ api: { proxy: { allow: ["https://api.example.com/v1"] } } }), /不含路径/);
  assert.throws(() => mergeConfig({ api: { proxy: { allow: "https://api.example.com" } } }), /数组/);
  assert.throws(() => mergeConfig({ api: { proxy: { allow: ["javascript:alert(1)"] } } }), /HTTP\(S\)/);
  assert.throws(() => mergeConfig({ api: { proxy: { timeoutMs: 10 } } }), /timeoutMs/);
  assert.throws(() => mergeConfig({ api: { proxy: { maxRequestBytes: 0 } } }), /maxRequestBytes/);
  assert.throws(() => mergeConfig({ api: { proxy: { maxConcurrent: 1000 } } }), /maxConcurrent/);
  const deduped = mergeConfig({ api: { proxy: { allow: ["https://api.example.com", "https://api.example.com"] } } });
  assert.deepEqual(deduped.api.proxy.allow, ["https://api.example.com"]);

  const guard = createAddressGuard(false);
  for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.1.1", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1"]) {
    assert.equal(guard(address), true, address);
  }
  for (const address of ["93.184.216.34", "2001:4860:4860::8888"]) assert.equal(guard(address), false, address);
  const relaxed = createAddressGuard(true);
  assert.equal(relaxed("127.0.0.1"), false);
  assert.equal(relaxed("10.0.0.1"), false);
  assert.equal(relaxed("224.0.0.1"), true);
  assert.equal(relaxed("::"), true);
});

test("代理转发保留目标方法、正文与业务头，并过滤凭据和 Set-Cookie", async () => {
  const upstream = await startUpstream(echoHandler);
  const proxy = await startProxy({ allow: [upstream.origin], allowPrivateNetworks: true });
  try {
    const getResponse = await callProxy(proxy.baseUrl, `${upstream.origin}/echo?x=1`, {
      headers: [["Cookie", "site=1"], ["Authorization", "Bearer token"], ["X-Custom", "value"]]
    });
    assert.equal(getResponse.status, 200);
    const getPayload = await getResponse.json();
    assert.equal(getPayload.method, "GET");
    assert.equal(getPayload.url, "/echo?x=1");
    assert.equal(getPayload.headers.cookie, undefined);
    assert.equal(getPayload.headers.authorization, "Bearer token");
    assert.equal(getPayload.headers["x-custom"], "value");
    assert.equal(getPayload.headers["accept-encoding"], "identity");

    const postResponse = await callProxy(proxy.baseUrl, `${upstream.origin}/echo`, {
      method: "POST",
      headers: [["Content-Type", "application/json"]],
      body: '{"answer":42}'
    });
    assert.equal(postResponse.status, 200);
    const postPayload = await postResponse.json();
    assert.equal(postPayload.method, "POST");
    assert.equal(postPayload.body, '{"answer":42}');
    assert.equal(postPayload.headers["content-type"], "application/json");

    const cookieResponse = await callProxy(proxy.baseUrl, `${upstream.origin}/set-cookie`);
    await cookieResponse.text();
    assert.equal(cookieResponse.headers.get("set-cookie"), null);
  } finally {
    await close(proxy.server);
    await close(upstream.server);
  }
});

test("代理拒绝未声明来源、受限地址、非 HTTP 目标、凭据地址和重定向", async () => {
  const upstream = await startUpstream(echoHandler);
  const other = await startUpstream((request, response) => response.end("other"));
  const proxy = await startProxy({ allow: [upstream.origin], allowPrivateNetworks: true });
  try {
    const notAllowed = await callProxy(proxy.baseUrl, `${other.origin}/`);
    assert.equal(notAllowed.status, 403);
    assert.equal(notAllowed.headers.get("x-docskit-proxy-error"), "1");
    assert.match((await notAllowed.json()).error, /未在合同或代理白名单/);

    const strictProxy = await startProxy({ allow: [upstream.origin] });
    try {
      const blocked = await callProxy(strictProxy.baseUrl, `${upstream.origin}/`);
      assert.equal(blocked.status, 403);
      assert.match((await blocked.json()).error, /受限制的网络范围/);
    } finally {
      await close(strictProxy.server);
    }

    const insecure = await callProxy(proxy.baseUrl, "ftp://127.0.0.1/file");
    assert.equal(insecure.status, 400);
    const credentials = await callProxy(proxy.baseUrl, `http://user:pass@127.0.0.1:${upstream.port}/`);
    assert.equal(credentials.status, 400);
    const redirect = await callProxy(proxy.baseUrl, `${upstream.origin}/redirect`);
    assert.equal(redirect.status, 502);
    assert.match((await redirect.json()).error, /重定向/);
  } finally {
    await close(proxy.server);
    await close(upstream.server);
    await close(other.server);
  }
});

test("代理执行大小、超时、并发和启用状态限制", async () => {
  const upstream = await startUpstream((request, response) => {
    if (request.url === "/large") {
      response.end("x".repeat(1000));
      return;
    }
    if (request.url === "/slow") {
      setTimeout(() => response.end("late"), 2000);
      return;
    }
    response.end("ok");
  });
  try {
    const limited = await startProxy({ allow: [upstream.origin], allowPrivateNetworks: true, maxRequestBytes: 10, maxResponseBytes: 10, timeoutMs: 1000, maxConcurrent: 1 });
    try {
      const requestTooLarge = await callProxy(limited.baseUrl, `${upstream.origin}/echo`, { method: "POST", body: "x".repeat(100) });
      assert.equal(requestTooLarge.status, 413);

      await assert.rejects(async () => {
        const response = await callProxy(limited.baseUrl, `${upstream.origin}/large`);
        await response.text();
      });

      const timedOut = await callProxy(limited.baseUrl, `${upstream.origin}/slow`);
      assert.equal(timedOut.status, 504);
      assert.match((await timedOut.json()).error, /超时/);

      const [first, second] = await Promise.all([
        callProxy(limited.baseUrl, `${upstream.origin}/slow`),
        callProxy(limited.baseUrl, `${upstream.origin}/slow`)
      ]);
      assert.deepEqual([first.status, second.status].sort(), [503, 504]);
    } finally {
      await close(limited.server);
    }

    const disabled = await startProxy({ enabled: false, allow: [upstream.origin], allowPrivateNetworks: true });
    try {
      const response = await callProxy(disabled.baseUrl, `${upstream.origin}/`);
      assert.equal(response.status, 404);
    } finally {
      await close(disabled.server);
    }
  } finally {
    await close(upstream.server);
  }
});

test("代理拒绝非法目标头、非法方法和无法解析的主机名", async () => {
  const upstream = await startUpstream(echoHandler);
  // 单标签超过 63 个字符会触发 DNS 立即失败，避免测试依赖真实网络查询。
  const unresolvableHost = "a".repeat(64);
  const proxy = await startProxy({ allow: [upstream.origin, `http://${unresolvableHost}`], allowPrivateNetworks: true });
  try {
    const invalidEncoding = await fetch(`${proxy.baseUrl}/api/proxy`, {
      method: "POST",
      headers: proxyHeaders(`${upstream.origin}/`, { method: "GET", headers: [] })
    });
    // 篡改为无法解码的请求头编码。
    const brokenEncoding = await fetch(`${proxy.baseUrl}/api/proxy`, {
      method: "POST",
      headers: {
        "X-Docskit-Target-Url": `${upstream.origin}/`,
        "X-Docskit-Target-Method": "GET",
        "X-Docskit-Target-Headers": "!!!"
      }
    });
    assert.equal(invalidEncoding.status, 200);
    assert.equal(brokenEncoding.status, 400);
    assert.match((await brokenEncoding.json()).error, /编码无效/);

    const invalidHeaderName = await callProxy(proxy.baseUrl, `${upstream.origin}/`, { headers: [["Bad Header", "x"]] });
    assert.equal(invalidHeaderName.status, 400);

    const invalidMethod = await callProxy(proxy.baseUrl, `${upstream.origin}/`, { method: "TRACE" });
    assert.equal(invalidMethod.status, 400);

    const unresolvable = await callProxy(proxy.baseUrl, `http://${unresolvableHost}/`);
    assert.equal(unresolvable.status, 502);
    assert.match((await unresolvable.json()).error, /无法解析/);
  } finally {
    await close(proxy.server);
    await close(upstream.server);
  }
});

test("代理拒绝跨站来源并过滤目标伪造的代理错误头", async () => {
  const upstream = await startUpstream(echoHandler);
  const proxy = await startProxy({ allow: [upstream.origin], allowPrivateNetworks: true });
  try {
    const sameOrigin = await callProxy(proxy.baseUrl, `${upstream.origin}/echo`, { extraHeaders: { Origin: proxy.baseUrl } });
    assert.equal(sameOrigin.status, 200);

    const crossOrigin = await callProxy(proxy.baseUrl, `${upstream.origin}/echo`, { extraHeaders: { Origin: "https://evil.test" } });
    assert.equal(crossOrigin.status, 403);
    assert.match((await crossOrigin.json()).error, /同源页面/);

    const crossSite = await callProxy(proxy.baseUrl, `${upstream.origin}/echo`, { extraHeaders: { "Sec-Fetch-Site": "cross-site" } });
    assert.equal(crossSite.status, 403);
    assert.match((await crossSite.json()).error, /跨站来源/);

    const spoofed = await callProxy(proxy.baseUrl, `${upstream.origin}/spoof-proxy-error`);
    assert.equal(spoofed.status, 200);
    assert.equal(spoofed.headers.get("x-docskit-proxy-error"), null);
    await spoofed.text();
  } finally {
    await close(proxy.server);
    await close(upstream.server);
  }
});

test("代理端点只接受 POST 且必须携带目标控制头", async () => {
  const upstream = await startUpstream(echoHandler);
  const proxy = await startProxy({ allow: [upstream.origin], allowPrivateNetworks: true });
  try {
    const getResponse = await fetch(`${proxy.baseUrl}/api/proxy`);
    assert.equal(getResponse.status, 405);
    assert.equal(getResponse.headers.get("x-docskit-proxy-error"), "1");

    const missingTarget = await fetch(`${proxy.baseUrl}/api/proxy`, { method: "POST", body: "x" });
    assert.equal(missingTarget.status, 400);
    assert.match((await missingTarget.json()).error, /缺少代理目标地址/);
  } finally {
    await close(proxy.server);
    await close(upstream.server);
  }
});
