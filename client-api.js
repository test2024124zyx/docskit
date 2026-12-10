/* 在线调试只在读者主动发送请求时连接目标 API。 */
(function (root, factory) {
  const commonjs = typeof module === "object" && module.exports;
  const api = factory(
    commonjs ? require("./client-api-renderer") : root.DocsKitApiRenderer,
    commonjs ? require("./client-api-snippets") : root.DocsKitApiSnippets,
    commonjs ? require("./client-api-view") : root.DocsKitApiView,
    commonjs ? require("./client-api-operations") : root.DocsKitApiOperations,
    commonjs ? require("./client-api-headers") : root.DocsKitApiHeaders
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitApi = api;
})(typeof window === "undefined" ? globalThis : window, function (renderer, snippets, view, operations, headerTools) {
  "use strict";
  const REQUEST_TIMEOUT_MS = 30000;
  const LIBRARY_TIMEOUT_MS = 30000;
  const libraryLoads = new WeakMap();
  let active = null;
  // 逐跳头和浏览器凭据不进入代理的目标请求头，服务端会再次过滤。
  const BLOCKED_TARGET_HEADERS = [
    "host", "cookie", "content-length", "connection", "keep-alive", "proxy-authenticate",
    "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding",
    "upgrade", "expect"
  ];
  const PROXY_RESPONSE_HEADERS_TO_DROP = ["content-encoding", "content-length", "transfer-encoding", "connection", "x-docskit-proxy-error"];

  function encodeBase64Url(window, text) {
    const Encoder = window.TextEncoder || globalThis.TextEncoder;
    const bytes = new Encoder().encode(text);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  // 合同第一个服务器作为默认 Base URL，变量使用默认值，相对地址基于当前页面解析。
  function serverBaseUrl(spec, window) {
    const server = Array.isArray(spec?.servers) ? spec.servers[0] : null;
    const variables = server?.variables && typeof server.variables === "object" ? server.variables : {};
    const raw = server && typeof server.url === "string" ? server.url : "/";
    const resolved = raw.replace(/\{([^{}]+)\}/g, (match, name) => {
      const variable = variables[name];
      return variable && typeof variable.default === "string" ? variable.default : match;
    });
    try { return new URL(resolved, window.location.href).href.replace(/\/$/, ""); }
    catch { return window.location.origin; }
  }

  // 用户 Base URL 只替换合同服务器的来源和路径前缀，保留接口自身的相对路径。
  function rewriteBaseUrl(url, defaultBase, base) {
    let parsedBase;
    try { parsedBase = new URL(base); } catch { return url; }
    if (!/^https?:$/.test(parsedBase.protocol) || parsedBase.username || parsedBase.password || parsedBase.search || parsedBase.hash) return url;
    const basePath = parsedBase.pathname.replace(/\/$/, "");
    let defaultPath = "";
    try { defaultPath = new URL(defaultBase).pathname.replace(/\/$/, ""); } catch { /* 使用完整路径 */ }
    const targetPath = url.pathname + url.search;
    let relative = targetPath;
    if (defaultPath && (targetPath === defaultPath || targetPath.startsWith(`${defaultPath}/`))) {
      relative = targetPath.slice(defaultPath.length) || "/";
    }
    try { return new URL(`${basePath}${relative}`, parsedBase.origin); }
    catch { return url; }
  }

  // 代理请求把目标方法、头和原始字节发给同源 /api/proxy；浏览器不再受目标 API 的 CORS 限制。
  async function createProxyRequest(window, targetUrl, init, input, requestLike) {
    const HeadersClass = window.Headers || globalThis.Headers;
    const FormDataClass = window.FormData || globalThis.FormData;
    const RequestClass = window.Request || globalThis.Request;
    const headers = new HeadersClass(init.headers || (requestLike ? input.headers : undefined));
    for (const name of BLOCKED_TARGET_HEADERS) headers.delete(name);
    let body = init.body;
    if (body === undefined && requestLike && input.body) {
      // Request 对象的请求体已经编码，复制后读取原始字节，避免消费调用方的流。
      const contentType = input.headers.get("content-type");
      if (contentType && !headers.has("content-type")) headers.set("content-type", contentType);
      body = await input.clone().arrayBuffer();
    } else if (body && FormDataClass && body instanceof FormDataClass) {
      // FormData 必须取浏览器实际编码后的字节和 boundary，代理不能重新编码。
      const encoded = new RequestClass(window.location.href, { method: "POST", body });
      const contentType = encoded.headers.get("content-type");
      if (contentType) headers.set("content-type", contentType);
      body = await encoded.arrayBuffer();
    }
    const entries = [];
    headers.forEach((value, name) => entries.push([name, value]));
    return {
      input: new URL("/api/proxy", window.location.href).href,
      init: {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Docskit-Target-Url": targetUrl.href,
          "X-Docskit-Target-Method": String(init.method || (requestLike ? input.method : "GET") || "GET").toUpperCase(),
          "X-Docskit-Target-Headers": encodeBase64Url(window, JSON.stringify(entries))
        },
        body,
        redirect: "manual"
      }
    };
  }

  function createConfiguration(reference, options = {}) {
    const window = options.window || globalThis.window;
    const controllers = options.controllers || new Set();
    const allowedOrigins = new Set([window.location.origin, ...(reference.connectSources || []), ...(options.proxy?.allow || [])]);
    const defaultBaseUrl = serverBaseUrl(reference.spec, window);
    const sourceUrl = new URL(window.location.href);
    sourceUrl.hash = "";
    const configuration = {
      // 保留原始示例语义，URL 仅提供相对服务器及引用的基址，合同直接从内存传入。
      spec: JSON.parse(JSON.stringify(reference.spec)),
      url: sourceUrl.href,
      defaultBaseUrl,
      allowedOrigins,
      layout: "BaseLayout",
      deepLinking: false,
      queryConfigEnabled: false,
      validatorUrl: null,
      persistAuthorization: false,
      withCredentials: false,
      displayRequestDuration: true,
      // 接口默认全部展开，页面不再需要两次点击才能进入调试。
      docExpansion: "full",
      // 底部 Schemas 目录不再展示，接口参数和响应内的模型定义仍然保留。
      defaultModelsExpandDepth: -1,
      requestSnippetsEnabled: true,
      requestSnippets: {
        generators: {
          curl_bash: { title: "cURL (bash)", syntax: "bash" },
          curl_powershell: { title: "cURL (PowerShell)", syntax: "powershell" },
          curl_cmd: { title: "cURL (CMD)", syntax: "bash" },
          javascript: { title: "JavaScript (Node.js)", syntax: "javascript" },
          python: { title: "Python", syntax: "python" }
        },
        defaultExpanded: true
      },
      oauth2RedirectUrl: new URL(`${(options.base || "").replace(/\/$/, "")}/vendor/oauth2-redirect.html`, window.location.href).href,
      plugins: [
        () => ({ fn: { requestSnippetGenerator_javascript: snippets.javascript, requestSnippetGenerator_python: snippets.python } }),
        (system) => view.plugin(system, {
          // 请求示例与真实请求共享同一份自定义请求头，名称冲突时以用户配置为准。
          prepareRequest: (request) => headerTools.mergeRequestHeaders(request, options.headerState?.entries || []),
          subscribe: options.headerState?.subscribe
        })
      ],
      requestInterceptor(request) {
        if (request.loadSpec) throw new Error("已阻止 API 组件自动读取外部规范或引用，请使用已打包的本地合同。");
        request.credentials = "omit";
        request.redirect = "error";
        request.userFetch = configuration.customFetch;
        if (options.headerState) request.headers = headerTools.mergeHeaders(request.headers, options.headerState.entries);
        return request;
      },
      async customFetch(input, init = {}) {
        if (options.isActive && !options.isActive()) throw new Error("调试页面已关闭，请重新打开后发送请求。");
        const requestLike = typeof input?.url === "string";
        let url = new URL(requestLike ? input.url : String(input), window.location.href);
        // 用户配置的 Base URL 在发送前改写目标，之后仍按白名单校验最终来源。
        const activeBase = options.baseUrlState?.value;
        if (activeBase) url = rewriteBaseUrl(url, defaultBaseUrl, activeBase);
        if (!/^https?:$/.test(url.protocol)) throw new Error("在线调试仅支持 HTTP 和 HTTPS 地址。");
        if (url.username || url.password) throw new Error("请在认证面板填写凭据，地址中不能包含用户名或密码。");
        if (!allowedOrigins.has(url.origin)) throw new Error("此 API 来源未声明，请先在 OpenAPI 的 servers 或 OAuth2 tokenUrl/refreshUrl 中配置并重新发布文档。");
        const signal = init.signal || input?.signal;
        if (signal?.aborted) throw new Error("请求已取消。");
        const controller = new window.AbortController();
        const cancel = () => controller.abort();
        let timedOut = false;
        let streamOwnsCleanup = false;
        signal?.addEventListener("abort", cancel, { once: true });
        controllers.add(controller);
        const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
        const cleanup = () => {
          window.clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          controllers.delete(controller);
        };
        const requestError = (error) => {
          if (timedOut) return new Error("请求超过 30 秒，请检查服务状态后重试。", { cause: error });
          if (controller.signal.aborted) return new Error("请求已取消。", { cause: error });
          if (error.name === "TypeError") return new Error("请求无法完成：请检查网络、HTTPS、目标 API 的跨域 CORS 配置，以及规范中声明的服务器地址。重定向不会自动跟随。", { cause: error });
          return error;
        };
        // 同源请求继续直连；代理启用时跨域请求交给文档站转发，目标 API 无需配置 CORS。
        const useProxy = options.proxy?.enabled === true && url.origin !== window.location.origin;
        const startedAt = window.performance?.now?.() || Date.now();
        const targetMethod = String(init.method || (requestLike ? input.method : "GET") || "GET").toUpperCase();
        const recordResult = (wrapped, headersValue) => {
          if (!options.recordResponse) return;
          try {
            const requestEntries = [];
            const requestHeaderSource = init.headers || (requestLike ? input.headers : undefined);
            if (requestHeaderSource) {
              new (window.Headers || globalThis.Headers)(requestHeaderSource).forEach((value, name) => requestEntries.push([name, value]));
            }
            const recording = options.recordResponse({
              documentPath: options.documentPath,
              method: targetMethod,
              url: url.href,
              status: wrapped.status,
              statusText: wrapped.statusText,
              headers: headersValue,
              requestHeaders: requestEntries,
              response: wrapped,
              durationMs: (window.performance?.now?.() || Date.now()) - startedAt
            });
            // 结果记录失败不能影响当前调试响应。
            if (recording && typeof recording.catch === "function") recording.catch(() => {});
          } catch { /* 记录失败不影响调试结果展示 */ }
        };
        try {
          // 字符串地址使用改写后的绝对 URL；Request 对象保留其方法与请求体。
          let fetchInput = requestLike ? input : url.href;
          let fetchInit = { ...init, signal: controller.signal, credentials: "omit", redirect: "error" };
          if (useProxy) {
            const proxied = await createProxyRequest(window, url, init, input, requestLike);
            fetchInput = proxied.input;
            fetchInit = { ...fetchInit, ...proxied.init, signal: controller.signal };
          }
          const response = await window.fetch(fetchInput, fetchInit);
          // 代理层错误通过专用响应头返回，转为可操作的中文错误，避免被误认为目标 API 的响应。
          if (useProxy && response.headers.get("x-docskit-proxy-error") === "1") {
            let message = "代理请求失败";
            try {
              const payload = await response.json();
              if (payload && typeof payload.error === "string" && payload.error) message = payload.error;
            } catch { /* 保持统一错误文案 */ }
            throw new Error(message);
          }
          let responseHeaders = response.headers;
          let responseUrl = response.url;
          if (useProxy) {
            responseHeaders = new (window.Headers || globalThis.Headers)(response.headers);
            for (const name of PROXY_RESPONSE_HEADERS_TO_DROP) responseHeaders.delete(name);
            responseUrl = url.href;
          }
          const ResponseClass = window.Response || globalThis.Response;
          if (!response.body?.getReader) {
            if (!useProxy) {
              recordResult(response, response.headers);
              return response;
            }
            const wrapped = new ResponseClass(null, { status: response.status, statusText: response.statusText, headers: responseHeaders });
            Object.defineProperty(wrapped, "url", { value: responseUrl });
            recordResult(wrapped, responseHeaders);
            return wrapped;
          }
          // fetch 只等到响应头；必须持续管理响应体，才能取消慢下载及流式响应。
          const reader = response.body.getReader();
          const Stream = window.ReadableStream || globalThis.ReadableStream;
          let streamController;
          const abortBody = () => {
            streamController.error(requestError(new Error("响应读取已取消")));
            void reader.cancel().catch(() => {});
            finish();
          };
          const finish = () => {
            controller.signal.removeEventListener("abort", abortBody);
            cleanup();
          };
          const body = new Stream({
            start(value) { streamController = value; },
            async pull(value) {
              try {
                const part = await reader.read();
                if (controller.signal.aborted) return;
                if (part.done) { value.close(); finish(); }
                else value.enqueue(part.value);
              } catch (error) { value.error(requestError(error)); finish(); }
            },
            async cancel(reason) {
              finish();
              await reader.cancel(reason);
            }
          });
          controller.signal.addEventListener("abort", abortBody, { once: true });
          streamOwnsCleanup = true;
          if (controller.signal.aborted) abortBody();
          const wrapped = new ResponseClass(body, { status: response.status, statusText: response.statusText, headers: responseHeaders });
          for (const key of ["url", "redirected", "type"]) Object.defineProperty(wrapped, key, { value: key === "url" ? responseUrl : response[key] });
          recordResult(wrapped, responseHeaders);
          return wrapped;
        } catch (error) {
          throw requestError(error);
        } finally {
          if (!streamOwnsCleanup) cleanup();
        }
      }
    };
    return configuration;
  }

  function loadLibrary(window, base) {
    if (libraryLoads.has(window)) return libraryLoads.get(window);
    const stylesheet = window.document.querySelector('link[data-docskit-swagger-style]');
    if (window.SwaggerUIBundle && stylesheet?.dataset.loaded === "true") return Promise.resolve(window.SwaggerUIBundle);
    const script = window.document.createElement("script");
    script.src = `${base.replace(/\/$/, "")}/vendor/swagger-ui-bundle.js`;
    script.dataset.docskitSwagger = "true";
    const style = stylesheet || window.document.createElement("link");
    style.rel = "stylesheet";
    style.href = `${base.replace(/\/$/, "")}/vendor/swagger-ui.css`;
    style.dataset.docskitSwaggerStyle = "true";
    const promise = new Promise((resolve, reject) => {
      let remaining = Number(!window.SwaggerUIBundle) + Number(style.dataset.loaded !== "true");
      const finish = (error) => {
        if (!error && --remaining > 0) return;
        window.clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        style.onload = null;
        style.onerror = null;
        if (error) {
          script.remove();
          style.remove();
          libraryLoads.delete(window);
          reject(error);
        } else resolve(window.SwaggerUIBundle);
      };
      const timer = window.setTimeout(() => finish(new Error("API 组件加载超时。")), LIBRARY_TIMEOUT_MS);
      script.onload = () => finish(window.SwaggerUIBundle ? null : new Error("API 组件未能初始化。"));
      script.onerror = () => finish(new Error("API 组件加载失败，请检查网络后重新加载。"));
      style.onload = () => { style.dataset.loaded = "true"; finish(); };
      style.onerror = () => finish(new Error("API 样式加载失败，请检查网络后重新加载。"));
      if (!window.SwaggerUIBundle) window.document.head.append(script);
      if (style.dataset.loaded !== "true" && !style.isConnected) window.document.head.append(style);
    });
    libraryLoads.set(window, promise);
    return promise;
  }

  function unmount() {
    if (!active) return;
    const previous = active;
    active = null;
    for (const controller of previous.controllers) controller.abort();
    try { previous.renderer?.unmount(); }
    finally {
      previous.tools?.unmount();
      previous.container.replaceChildren();
      previous.container.ownerDocument.documentElement.classList.toggle("dark-mode", previous.originalDarkMode);
    }
  }

  async function mount(container, reference, options = {}) {
    unmount();
    const window = container.ownerDocument.defaultView;
    const baseUrlState = { value: "" };
    const headerState = headerTools?.createState
      ? headerTools.createState({ window, documentPath: options.documentPath || "" })
      : null;
    const context = { container, theme: options.theme, controllers: new Set(), renderer: null, tools: null, baseUrlState, headerState, originalDarkMode: window.document.documentElement.classList.contains("dark-mode") };
    active = context;
    container.setAttribute("aria-busy", "true");
    container.textContent = "正在加载 API 文档与在线调试…";
    try {
      const SwaggerUI = await loadLibrary(window, options.base || "");
      // 用户已经导航离开时，不让迟到的脚本重新挂载旧文档。
      if (active !== context) return;
      container.replaceChildren();
      // 工具栏属于调试面板本身，Swagger UI 渲染在独立宿主中避免互相清空。
      const toolbarHost = window.document.createElement("div");
      toolbarHost.className = "api-toolbar-host";
      const swaggerHost = window.document.createElement("div");
      swaggerHost.className = "api-swagger-host";
      container.append(toolbarHost, swaggerHost);
      const configurationOptions = { ...options, window, controllers: context.controllers, isActive: () => active === context, baseUrlState, headerState };
      context.configuration = createConfiguration(reference, configurationOptions);
      context.tools = operations?.create ? operations.create({
        window,
        container: swaggerHost,
        toolbarHost,
        documentPath: options.documentPath || "",
        baseUrlState,
        headerState,
        defaultBaseUrl: context.configuration.defaultBaseUrl,
        allowedOrigins: context.configuration.allowedOrigins
      }) : null;
      configurationOptions.recordResponse = context.tools ? (payload) => context.tools.recordResponse(payload) : undefined;
      context.renderer = renderer.create({ window, base: options.base || "" });
      context.instance = SwaggerUI({ ...context.configuration, domNode: swaggerHost, plugins: [...context.configuration.plugins, context.renderer.plugin] });
      await context.renderer.mount();
      if (active !== context) return;
      context.tools?.start();
      syncThemeClasses(context);
    } catch (error) {
      if (active !== context) return;
      context.tools?.unmount();
      context.renderer?.unmount();
      container.replaceChildren();
      const message = window.document.createElement("p");
      message.setAttribute("role", "alert");
      message.textContent = error.message || "API 文档暂时无法显示。";
      const retry = window.document.createElement("button");
      retry.type = "button";
      retry.textContent = "重新加载";
      retry.addEventListener("click", () => { void mount(container, reference, { ...options, theme: context.theme }); }, { once: true });
      container.append(message, retry);
    } finally {
      if (active === context) container.removeAttribute("aria-busy");
    }
  }

  function updateTheme(theme) {
    if (!active) return;
    // 冷加载与失败重试期间也保存最新主题，组件完成初始化后直接采用当前选择。
    active.theme = theme;
    syncThemeClasses(active);
  }

  function syncThemeClasses(context) {
    if (active !== context) return;
    // 直接采用组件官方深色主题，保留当前表单和请求结果。
    context.container.ownerDocument.documentElement.classList.toggle("dark-mode", context.theme === "dark");
  }

  return { createConfiguration, mount, unmount, updateTheme };
});
