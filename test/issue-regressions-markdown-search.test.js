"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const markdown = require("../markdown");
const markdownText = require("../markdown-text");
const compat = require("../markdown-compat");
const mediaTypes = require("../media-types");
const contentSearch = require("../content-search");
const searchCore = require("../search-core");
const openapi = require("../openapi");
const { apiConnectSources } = require("../server-api-policy");
const { handleRequest, mergeConfig } = require("../server");
const { Writable } = require("node:stream");

function memoryResponse() {
  const chunks = [];
  const response = new Writable({ write(chunk, encoding, cb) { chunks.push(Buffer.from(chunk)); cb(); } });
  response.statusCode = 200;
  response.headers = {};
  response.writeHead = (status, headers = {}) => { response.statusCode = status; response.headers = headers; response.headersSent = true; return response; };
  response.body = () => Buffer.concat(chunks).toString("utf8");
  return response;
}

const ROOT_DIR = path.resolve(__dirname, "..");

async function withTempDir(callback) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "docskit-issue-ms-"));
  try { return await callback(dir); }
  finally { await fsp.rm(dir, { recursive: true, force: true }); }
}

// ---------- Group 1: Infra, Docker, CI, Package & Docs (#6, #15, #19, #21, #69, #71) ----------

test("#15/#19/#21/#6/#69/#71: Dockerfile、CI、Node 引擎与文档契约保持一致", () => {
  const dockerfile = fs.readFileSync(path.join(ROOT_DIR, "Dockerfile"), "utf8");
  assert.match(dockerfile, /theme-init\.js/, "#19: Dockerfile 必须复制 theme-init.js");
  assert.match(dockerfile, /process\.env\.PORT/, "#15: Dockerfile HEALTHCHECK 必须读取 PORT");

  const workflow = fs.readFileSync(path.join(ROOT_DIR, ".github/workflows/validate.yml"), "utf8");
  assert.match(workflow, /24\.15\.0/, "#21: CI 矩阵应覆盖 Node 24.15.0 下限");
  assert.match(workflow, /\/theme-init\.js/, "#19: 容器冒烟检查应验证 /theme-init.js");
  assert.match(workflow, /PORT=8080/, "#15: 容器检查应覆盖非默认 PORT 健康检查");

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
  assert.equal(pkg.engines.node, ">=24.15.0", "#21: package.json engines.node 应与锁定 jsdom 一致");

  const dockerDoc = fs.readFileSync(path.join(ROOT_DIR, "docs/getting-started/docker-deployment.md"), "utf8");
  assert.match(dockerDoc, /process\.env\.PORT/, "#15: Compose 健康检查文档应读取 PORT");
  assert.match(dockerDoc, /DOCS_DIR=\/app\/site-docs/, "#71: 自定义镜像文档应推荐使用独立文档目录");
  assert.match(dockerDoc, /site\.url/, "#6: HTTPS 反向代理文档应以 site.url 说明同源与 SEO 契约");

  const skillMarkdown = fs.readFileSync(path.join(ROOT_DIR, "skills/docskit-doc-writing/references/markdown.md"), "utf8");
  assert.doesNotMatch(skillMarkdown, /不提供转发代理/, "#69: Skill 文档不应与默认 /api/proxy 矛盾");
  assert.match(skillMarkdown, /\/api\/proxy/, "#69: Skill 文档应准确说明动态默认代理模式");
});

// ---------- Group 2 & 3: Markdown, Compat, Media & Search ----------

test("#23: 搜索按目录筛选在分页截断前执行并返回准确总数", async () => {
  const documents = [];
  for (let index = 0; index < 120; index += 1) {
    const dir = index < 105 ? "alpha" : "beta";
    const docPath = `${dir}/doc-${index}.md`;
    const body = `# 文档 ${index}\n\n共享关键词 sharedtoken 内容。`;
    const fields = contentSearch.buildSearchFields(body, docPath);
    documents.push({
      path: docPath,
      title: `文档 ${index}`,
      description: "",
      body,
      ...fields,
      searchText: searchCore.normalizeSearchText(`文档 ${index}\n${docPath}\n${fields.searchText}`)
    });
  }
  const betaPage = searchCore.searchDocumentsPage(documents, "sharedtoken", { dir: "beta", offset: 0, limit: 10 });
  assert.equal(betaPage.total, 15);
  assert.equal(betaPage.results.length, 10);
  assert.ok(betaPage.results.every((item) => item.path.startsWith("beta/")));

  const alphaLast = searchCore.searchDocumentsPage(documents, "sharedtoken", { dir: "alpha", offset: 100, limit: 10 });
  assert.equal(alphaLast.total, 105);
  assert.equal(alphaLast.results.length, 5);

  const response = memoryResponse();
  await handleRequest(
    { method: "GET", url: "/api/search?q=sharedtoken&dir=beta&offset=5&limit=5", headers: { host: "localhost:3000" } },
    response,
    {
      loadConfig: async () => ({ config: mergeConfig({}), docsDir: path.join(ROOT_DIR, "docs"), configStatus: { status: "ready" } }),
      getDocumentIndex: async () => ({ documents, directoryMetadata: new Map(), health: { status: "ready" } })
    }
  );
  assert.equal(response.statusCode, 200);
  const payload = JSON.parse(response.body());
  assert.equal(payload.total, 15);
  assert.equal(payload.results.length, 5);
  assert.ok(payload.results.every((item) => item.path.startsWith("beta/")));
});

test("#24: 显式自定义标题 ID 在渲染与搜索章节锚点中完全一致", () => {
  const body = "# 概述\n\n## 安装步骤 {#custom-install .highlight}\n\n这里介绍部署令牌 deploytoken。\n";
  const rendered = markdown.renderMarkdown(body, "guide.md");
  assert.equal(rendered.headings[1].id, "custom-install");
  assert.match(rendered.html, /id="custom-install"/);

  const fields = contentSearch.buildSearchFields(body, "guide.md");
  const section = fields.sections.find((item) => item.title === "安装步骤");
  assert.ok(section);
  assert.equal(section.id, "custom-install");

  const results = searchCore.searchDocuments([{
    path: "guide.md",
    title: "概述",
    description: "",
    ...fields,
    searchText: searchCore.normalizeSearchText(`概述\nguide.md\n${fields.searchText}`)
  }], "deploytoken");
  assert.equal(results[0].hash, "#custom-install");
});

test("#26: NFKC 全角字符、连字和组合变音符号的摘要与前端高亮精准对齐原文", async () => {
  const source = "前缀说明 ＡＰＩ 与 ﬁle 以及 café（cafe\u0301）详情。";
  const matches = searchCore.findNormalizedMatches(source, ["api", "file", "café"]);
  assert.deepEqual(
    matches.map((item) => source.slice(item.start, item.end)),
    ["ＡＰＩ", "ﬁle", "café", "cafe\u0301"]
  );
  const snippet = searchCore.snippet(source, ["api"]);
  assert.ok(snippet.includes("ＡＰＩ"));

  const dom = new JSDOM('<!doctype html><html><body><div class="app-shell"></div><div class="search-modal"><div class="search-input-wrap"><input id="search-input" /></div><div id="search-results"></div><span id="search-status"></span></div></body></html>', { url: "https://docs.test/" });
  try {
    const createSearch = require("../client-search");
    const searchUi = createSearch({
      state: { config: { search: {} }, tree: [], documents: [], searchRequestId: 0, searchResults: [], selectedSearchIndex: -1 },
      window: dom.window,
      document: dom.window.document,
      docUrl: (p, h) => `/?doc=${encodeURIComponent(p)}${h || ""}`,
      iconSvg: () => "",
      escapeHtml: (v) => String(v),
      requestJson: async () => ({ results: [{ path: "a.md", title: "示例", snippet: source }], total: 1 }),
      staticBuildData: () => null,
      staticUrl: (v) => v,
      createAbortController: () => new AbortController(),
      loadDocument: () => {},
      beforeOpen: () => {}
    });
    searchUi.openSearch();
    const input = dom.window.document.getElementById("search-input");
    input.value = "api file";
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 230));
    const highlighted = Array.from(dom.window.document.querySelectorAll("#search-results mark"), (node) => node.textContent);
    assert.deepEqual(highlighted, ["ＡＰＩ", "ﬁle"]);
  } finally {
    dom.window.close();
  }
});

test("#27: 已引用脚注进入搜索索引并生成匹配锚点，未引用脚注不进入索引", () => {
  const body = "# 指南\n\n正文说明[^used]。\n\n[^used]: 这里包含可见脚注关键词 visiblefootnotekey。\n\n[^unused]: 这里包含未引用关键词 orphanfootnotekey。\n";
  const rendered = markdown.renderMarkdown(body, "guide.md");
  const fields = contentSearch.buildSearchFields(body, "guide.md");
  assert.ok(fields.plainBody.includes("visiblefootnotekey"));
  assert.equal(fields.plainBody.includes("orphanfootnotekey"), false);
  const footSection = fields.sections.find((item) => item.text.includes("visiblefootnotekey"));
  assert.ok(footSection);
  assert.ok(rendered.html.includes(`id="${footSection.id}"`));
});

test("#28: ATX 标题保留 C# 与转义 #，只去除空白分隔的尾部闭合 #", () => {
  assert.equal(markdownText.stripAtxClosingHashes("C#"), "C#");
  assert.equal(markdownText.stripAtxClosingHashes("C# ###"), "C#");
  assert.equal(markdownText.stripAtxClosingHashes("Topic \\###"), "Topic \\###");
  const rendered = markdown.renderMarkdown("## C#\n\n## Intro ###\n", "lang.md");
  assert.equal(rendered.headings[0].title, "C#");
  assert.equal(rendered.headings[1].title, "Intro");
  assert.match(rendered.html, />C#</);
});

test("#29: 兼容 HTML 块回填保留字面量 $$、$& 与 $1", () => {
  const source = "# 费用\n\n<div>价格为 $$100 与 $&amp; 以及 $1 和 $'。</div>\n";
  const rendered = markdown.renderMarkdown(source, "price.md");
  assert.ok(rendered.html.includes("$$100"));
  assert.ok(rendered.html.includes("$&amp;"));
  assert.ok(rendered.html.includes("$1"));
  assert.ok(rendered.html.includes("$'"));
});

test("#31: 含 # 或字面 %20 的真实文件名与带查询/锚点的 URL 区分处理", () => {
  assert.equal(mediaTypes.extensionOf("docs/report#1.pdf"), ".pdf");
  assert.equal(mediaTypes.classifyAsset("docs/report#1.pdf"), "download");
  assert.equal(mediaTypes.fileNameFromPath("docs/report#1.pdf"), "report#1.pdf");
  assert.equal(mediaTypes.fileNameFromPath("docs/file%20literal.png"), "file%20literal.png");
  assert.equal(mediaTypes.extensionOf("https://cdn.test/img.png?v=1#top", { isUrl: true }), ".png");
  assert.equal(mediaTypes.fileNameFromPath("https://cdn.test/my%20file.pdf?v=1#p=2", { isUrl: true }), "my file.pdf");
});

test("#44: 本地资源链接与图片在动态和静态模式下保留安全的查询参数与锚点", () => {
  const dynamicImg = markdown.imageTarget("diagram.svg?theme=dark#layer1", "guide/a.md");
  assert.equal(dynamicImg.assetPath, "guide/diagram.svg");
  assert.equal(dynamicImg.href, "/api/asset?path=guide%2Fdiagram.svg&theme=dark#layer1");

  const dynamicPdf = markdown.markdownTarget("manual.pdf?download=1#page=3", "guide/a.md", "document");
  assert.equal(dynamicPdf.assetPath, "guide/manual.pdf");
  assert.equal(dynamicPdf.href, "/api/download?path=guide%2Fmanual.pdf&download=1#page=3");

  // 不允许用户查询参数覆盖服务端 path 参数。
  const guarded = markdown.imageTarget("diagram.svg?path=evil.png&v=2", "guide/a.md");
  assert.equal(guarded.href, "/api/asset?path=guide%2Fdiagram.svg&v=2");

  const staticRendered = markdown.renderMarkdown("![图](diagram.svg?v=2#view)\n\n[手册](manual.pdf#page=4)\n", "guide/a.md", {
    links: { asset: (target) => `/docs/assets/${target}` }
  });
  assert.match(staticRendered.html, /src="\/docs\/assets\/guide\/diagram\.svg\?v=2#view"/);
  assert.match(staticRendered.html, /href="\/docs\/assets\/guide\/manual\.pdf#page=4"/);
});

test("#59: 标题中的路径占位符 {userId} 不被误剥离，合法属性块仍正常解析", () => {
  assert.deepEqual(markdownText.splitHeadingAttributes("GET /users/{userId}"), { text: "GET /users/{userId}", id: "" });
  assert.deepEqual(markdownText.splitHeadingAttributes("Overview {#custom .lead}"), { text: "Overview", id: "custom" });
  assert.deepEqual(markdownText.splitHeadingAttributes("Literal \\{#keep}"), { text: "Literal \\{#keep}", id: "" });
  const rendered = markdown.renderMarkdown("## GET /users/{userId}\n\n## Literal \\{#keep}\n", "api.md");
  assert.equal(rendered.headings[0].title, "GET /users/{userId}");
  assert.equal(rendered.headings[1].title, "Literal {#keep}");
});

test("#62: 标点不同的脚注标签分配唯一且配对的锚点 ID，不与正文标题冲突", () => {
  const source = "# fn-v10\n\n第一[^v1.0]与第二[^v10]。\n\n[^v1.0]: 脚注一。\n\n[^v10]: 脚注二。\n";
  const rendered = markdown.renderMarkdown(source, "notes.md");
  const dom = new JSDOM(rendered.html);
  try {
    const ids = Array.from(dom.window.document.querySelectorAll("[id]"), (node) => node.id);
    assert.equal(new Set(ids).size, ids.length, "所有锚点 ID 必须唯一");
    const refs = Array.from(dom.window.document.querySelectorAll(".footnote-ref a"));
    assert.equal(refs.length, 2);
    for (const ref of refs) {
      const targetId = ref.getAttribute("href").slice(1);
      assert.ok(dom.window.document.getElementById(targetId), `脚注目标 ${targetId} 必须存在`);
    }
  } finally {
    dom.window.close();
  }
});

test("#65: code-group 遇到内层闭合围栏时降级回退，不吞噬后续正文", () => {
  const source = [
    "::: code-group",
    "```md",
    "示例开始",
    "```",
    "后续重要段落 importantaftertext。",
    ":::"
  ].join("\n");
  const prepared = compat.prepare(source);
  const rendered = markdown.renderMarkdown(source, "group.md");
  assert.ok(prepared.warnings.length > 0 || rendered.html.includes("importantaftertext"));
  assert.ok(rendered.html.includes("importantaftertext"));
});

test("#67: firstHeading 跳过围栏代码、缩进代码、数学块与 HTML 注释，并支持 Setext 标题", () => {
  const source = [
    "<!--",
    "# 注释里的伪标题",
    "-->",
    "",
    "```bash",
    "# 代码里的注释",
    "```",
    "",
    "    # 缩进代码里的注释",
    "",
    "$$",
    "# 数学块里的符号",
    "$$",
    "",
    "真实 Setext 标题",
    "==============="
  ].join("\n");
  assert.equal(markdownText.firstHeading(source), "真实 Setext 标题");
});

test("#70: 搜索索引包含兼容块文本与提示框标题，并排除 HTML 注释", () => {
  const body = [
    "# 指南",
    "",
    "<!-- secretcommentkeyword -->",
    "",
    "!!! note \"重要提示标题\"",
    "    兼容块内关键内容 compatsearchable。",
    "",
    "<details><summary>折叠详情</summary>折叠正文 detailssearchable</details>"
  ].join("\n");
  const fields = contentSearch.buildSearchFields(body, "guide.md");
  assert.ok(fields.plainBody.includes("重要提示标题"));
  assert.ok(fields.plainBody.includes("compatsearchable"));
  assert.ok(fields.plainBody.includes("detailssearchable"));
  assert.equal(fields.plainBody.includes("secretcommentkeyword"), false);
});

// ---------- Group 4: OpenAPI & API Policy (#42, #46, #49, #56, #63) ----------

test("#42: OpenAPI 3.1 解析 schema $id 相对基准并拒绝远端 $id 下的相对引用", async () => {
  await withTempDir(async (dir) => {
    await fsp.mkdir(path.join(dir, "schemas"), { recursive: true });
    await fsp.writeFile(path.join(dir, "schemas/item.json"), JSON.stringify({
      type: "object",
      properties: { id: { type: "string" } }
    }));
    await fsp.writeFile(path.join(dir, "ok.json"), JSON.stringify({
      openapi: "3.1.0",
      info: { title: "3.1", version: "1" },
      paths: {},
      components: {
        schemas: {
          Container: {
            $id: "./schemas/container.json",
            type: "object",
            properties: { item: { $ref: "./item.json" } }
          }
        }
      }
    }));
    const ok = await openapi.loadApiReference(dir, "api.md", "ok.json");
    assert.equal(ok.spec.components.schemas.Container.properties.item.type, "object");

    await fsp.writeFile(path.join(dir, "remote-id.json"), JSON.stringify({
      openapi: "3.1.0",
      info: { title: "3.1 remote", version: "1" },
      paths: {},
      components: {
        schemas: {
          Bad: {
            $id: "https://remote.example/schemas/base.json",
            type: "object",
            properties: { item: { $ref: "./item.json" } }
          }
        }
      }
    }));
    await assert.rejects(() => openapi.loadApiReference(dir, "api.md", "remote-id.json"), /外部引用|\$id/);
  });
});

test("#46: OpenAPI 保留 link.requestBody、link.parameters 与 x-* 扩展中的字面量 $ref，同时解析 schema 属性中的 x-*", async () => {
  await withTempDir(async (dir) => {
    await fsp.writeFile(path.join(dir, "tag.json"), JSON.stringify({ type: "string", description: "external tag" }));
    await fsp.writeFile(path.join(dir, "spec.json"), JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Ext", version: "1", "x-meta": { $ref: "https://literal.invalid/doc" } },
      paths: {
        "/items": {
          "x-path-ext": { $ref: "#/literal/not-a-ref" },
          get: {
            responses: {
              "200": {
                description: "OK",
                links: {
                  Next: {
                    operationId: "next",
                    parameters: { payload: { $ref: "#/not-resolved" } },
                    requestBody: { $ref: "https://literal.invalid/body" }
                  }
                }
              }
            }
          }
        }
      },
      components: {
        schemas: {
          Obj: {
            type: "object",
            properties: {
              "x-tag": { $ref: "./tag.json" }
            }
          }
        }
      }
    }));
    const ref = await openapi.loadApiReference(dir, "api.md", "spec.json");
    assert.equal(ref.spec.info["x-meta"].$ref, "https://literal.invalid/doc");
    assert.equal(ref.spec.paths["/items"]["x-path-ext"].$ref, "#/literal/not-a-ref");
    assert.deepEqual(ref.spec.paths["/items"].get.responses["200"].links.Next.parameters.payload, { $ref: "#/not-resolved" });
    assert.equal(ref.spec.paths["/items"].get.responses["200"].links.Next.requestBody.$ref, "https://literal.invalid/body");
    assert.equal(ref.spec.components.schemas.Obj.properties["x-tag"].type, "string");
  });
});

test("#49: OpenAPI JSON 与 YAML 中的超安全整数均明确报错并包含字段路径与原始字面量", async () => {
  await withTempDir(async (dir) => {
    const big = "9007199254740993";
    await fsp.writeFile(path.join(dir, "big.json"), `{"openapi":"3.0.3","info":{"title":"Big","version":"1"},"paths":{},"components":{"examples":{"Id":{"value":{"id":${big}}}}}}`);
    await assert.rejects(
      () => openapi.loadApiReference(dir, "api.md", "big.json"),
      (error) => error.message.includes(big) && error.message.includes("/components/examples/Id/value/id")
    );
    await fsp.writeFile(path.join(dir, "big.yaml"), `openapi: "3.0.3"\ninfo:\n  title: BigYaml\n  version: "1"\npaths: {}\ncomponents:\n  examples:\n    Id:\n      value:\n        id: -${big}\n`);
    await assert.rejects(
      () => openapi.loadApiReference(dir, "api.md", "big.yaml"),
      (error) => error.message.includes(`-${big}`) && error.message.includes("/components/examples/Id/value/id")
    );
  });
});

test("#56: 外部文件同时被 schema 与 externalValue 引用时，外部示例保持原始未改写内容", async () => {
  await withTempDir(async (dir) => {
    await fsp.writeFile(path.join(dir, "schema.json"), JSON.stringify({
      type: "object",
      default: { label: "plain" }
    }));
    for (const version of ["3.0.3", "3.1.0"]) {
      await fsp.writeFile(path.join(dir, `api-${version}.json`), JSON.stringify({
        openapi: version,
        info: { title: "Demo", version: "1" },
        paths: {},
        components: {
          schemas: { Shared: { $ref: "schema.json" } },
          examples: { Demo: { externalValue: "schema.json" } }
        }
      }));
      const loaded = await openapi.loadApiReference(dir, "api.md", `api-${version}.json`);
      assert.deepEqual(loaded.spec.components.schemas.Shared.default, { label: "plain" });
      assert.deepEqual(loaded.spec.components.examples.Demo.value, { type: "object", default: { label: "plain" } });
    }
  });
});

test("#63: apiConnectSources 忽略 paths、webhooks、securitySchemes 和 flows 中的 x-* 扩展键", () => {
  const sources = apiConnectSources([{
    path: "api.md",
    apiReference: {
      spec: {
        openapi: "3.1.0",
        servers: [{ url: "https://api.example.test/v1" }],
        paths: {
          "x-custom-paths": { servers: [{ url: "ftp://invalid.test" }] },
          "/items": {
            "x-path-meta": { servers: [{ url: "ftp://invalid.test" }] },
            get: { responses: { "200": { description: "ok" } } }
          }
        },
        webhooks: {
          "x-webhook-meta": { post: { servers: [{ url: "ftp://invalid.test" }] } }
        },
        components: {
          securitySchemes: {
            "x-scheme-meta": { type: "oauth2", flows: { clientCredentials: { tokenUrl: "ftp://invalid.test" } } },
            oauth: {
              type: "oauth2",
              flows: {
                "x-flow-meta": { tokenUrl: "ftp://invalid.test" },
                clientCredentials: { tokenUrl: "https://auth.example.test/token" }
              }
            }
          }
        }
      }
    }
  }]);
  assert.deepEqual(sources.sort(), ["https://api.example.test", "https://auth.example.test"]);
});

test("#81: URL 形式的链接文字不会被再次自动链接，保留外层目标且独立裸 URL 保持自动链接", () => {
  const source = [
    "[https://old.example/guide](new.md)",
    "",
    "[https://old.example/ref][target]",
    "",
    "[https://old.example/shortcut]",
    "",
    "[<https://old.example/angle>](new.md)",
    "",
    "[**https://old.example/bold** (`v1`)](new.md)",
    "",
    "[<a href=\"https://evil.example\">nested</a>](new.md)",
    "",
    "[![logo](assets/logo.png)](new.md)",
    "",
    "独立链接：https://standalone.example/docs",
    "",
    "[target]: new.md",
    "[https://old.example/shortcut]: new.md"
  ].join("\n");

  const dynamicHtml = markdown.renderMarkdown(source, "guide.md").html;
  const dom = new JSDOM(`<div>${dynamicHtml}</div>`);
  const paragraphs = Array.from(dom.window.document.querySelectorAll("p"));

  // 行内 URL 链接文字：唯一锚点且指向 new.md
  const inlineLinks = paragraphs[0].querySelectorAll("a");
  assert.equal(inlineLinks.length, 1);
  assert.equal(inlineLinks[0].textContent, "https://old.example/guide");
  assert.equal(inlineLinks[0].getAttribute("href"), "/?doc=new.md");
  assert.equal(inlineLinks[0].dataset.docPath, "new.md");

  // 引用式和简写引用式 URL 链接文字
  for (const [idx, label] of [[1, "https://old.example/ref"], [2, "https://old.example/shortcut"]]) {
    const links = paragraphs[idx].querySelectorAll("a");
    assert.equal(links.length, 1);
    assert.equal(links[0].textContent, label);
    assert.equal(links[0].getAttribute("href"), "/?doc=new.md");
    assert.equal(links[0].dataset.docPath, "new.md");
  }

  // 尖括号 URL、加粗/代码混合、内联 HTML <a> 均不产生嵌套锚点
  assert.equal(paragraphs[3].querySelectorAll("a").length, 1);
  assert.equal(paragraphs[3].querySelector("a").getAttribute("href"), "/?doc=new.md");
  assert.equal(paragraphs[3].querySelector("a").textContent, "<https://old.example/angle>");

  assert.equal(paragraphs[4].querySelectorAll("a").length, 1);
  assert.equal(paragraphs[4].querySelector("a strong").textContent, "https://old.example/bold");
  assert.equal(paragraphs[4].querySelector("a code").textContent, "v1");

  assert.equal(paragraphs[5].querySelectorAll("a").length, 1);
  assert.equal(paragraphs[5].querySelector("a").getAttribute("href"), "/?doc=new.md");

  // 带图片的链接正常保留 <a><img></a>
  assert.equal(paragraphs[6].querySelectorAll("a").length, 1);
  assert.equal(paragraphs[6].querySelectorAll("a img").length, 1);
  assert.equal(paragraphs[6].querySelector("a").getAttribute("href"), "/?doc=new.md");

  // 独立裸 URL 仍转成外链
  const standalone = paragraphs[7].querySelectorAll("a");
  assert.equal(standalone.length, 1);
  assert.equal(standalone[0].getAttribute("href"), "https://standalone.example/docs");
  assert.equal(standalone[0].getAttribute("target"), "_blank");

  // 静态输出链路改写同样只保留单一锚点
  const staticHtml = markdown.renderMarkdown("[https://old.example/guide](new.md)", "guide.md", {
    links: { document: (docPath, hash) => `/docs/${docPath.replace(/\.md$/, ".html")}${hash || ""}` }
  }).html;
  const staticDom = new JSDOM(`<div>${staticHtml}</div>`);
  const staticAnchors = staticDom.window.document.querySelectorAll("a");
  assert.equal(staticAnchors.length, 1);
  assert.equal(staticAnchors[0].textContent, "https://old.example/guide");
  assert.equal(staticAnchors[0].getAttribute("href"), "/docs/new.html");
  assert.equal(staticAnchors[0].dataset.docPath, "new.md");
});
