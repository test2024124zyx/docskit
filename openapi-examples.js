"use strict";

const { randomUUID } = require("node:crypto");
const path = require("node:path");

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const COMPONENTS = { schemas: "schema", examples: "example", parameters: "parameter", headers: "parameter", requestBodies: "body", responses: "response", callbacks: "callback", pathItems: "path", links: "link", securitySchemes: "security" };
const CHILDREN = {
  root: { info: "info", servers: "list:server", paths: "pathsMap", webhooks: "extMap:path", components: "components", tags: "list:tag", externalDocs: "externalDocs" },
  info: { contact: "extObject", license: "extObject" },
  server: { variables: "extMap:extObject" },
  tag: { externalDocs: "externalDocs" },
  externalDocs: {},
  extObject: {},
  path: { servers: "list:server", parameters: "list:parameter", ...Object.fromEntries(METHODS.map((method) => [method, "operation"])) },
  operation: { servers: "list:server", externalDocs: "externalDocs", parameters: "list:parameter", requestBody: "body", responses: "extMap:response", callbacks: "extMap:callback" },
  parameter: { schema: "schema", content: "map:media", examples: "map:example" },
  body: { content: "map:media" },
  response: { content: "map:media", headers: "map:parameter", links: "extMap:link" },
  link: { server: "server" },
  security: { flows: "extMap:extObject" },
  media: { schema: "schema", examples: "map:example", encoding: "map:encoding" },
  encoding: { headers: "map:parameter" },
  schema: {
    externalDocs: "externalDocs", xml: "extObject", discriminator: "extObject",
    properties: "map:schema", patternProperties: "map:schema", $defs: "map:schema", definitions: "map:schema", dependentSchemas: "map:schema", dependencies: "map:schema",
    items: "schema", additionalItems: "schema", prefixItems: "list:schema", allOf: "list:schema", anyOf: "list:schema", oneOf: "list:schema",
    not: "schema", if: "schema", then: "schema", else: "schema", contains: "schema", propertyNames: "schema", additionalProperties: "schema",
    unevaluatedProperties: "schema", unevaluatedItems: "schema", contentSchema: "schema"
  }
};

function referenceValue(document, fragment) {
  if (!fragment || fragment === "#") return document;
  let pointer;
  try { pointer = decodeURIComponent(fragment.slice(1)); }
  catch (error) { throw new Error(`OpenAPI 引用锚点编码无效：${fragment}`, { cause: error }); }
  // 命名 schema 锚点由 JSON Schema 解析器校验，不把它当作文件地址读取。
  if (!pointer.startsWith("/")) return null;
  let current = document;
  for (const segment of pointer.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, segment)) throw new Error(`OpenAPI 引用目标不存在：${fragment}`);
    current = current[segment];
  }
  return current;
}

function baseDirectory(basePath) {
  const value = String(basePath || "");
  if (!value) return ".";
  if (value.endsWith("/")) return value.slice(0, -1) || ".";
  return path.posix.dirname(value);
}

function resolveSchemaIdBase(currentBase, rawId) {
  const value = String(rawId || "").trim();
  if (!value) return currentBase;
  if (/[\u0000-\u001f\\?]/.test(value)) throw new Error(`无效的 OpenAPI 3.1 $id：${rawId}`);
  const hashIndex = value.indexOf("#");
  if (hashIndex >= 0 && hashIndex < value.length - 1) throw new Error(`OpenAPI 3.1 $id 不允许包含非空锚点：${rawId}`);
  const idPart = hashIndex >= 0 ? value.slice(0, hashIndex) : value;
  if (!idPart) return currentBase;
  if (/^[a-z][a-z\d+.-]*:/i.test(idPart) || idPart.startsWith("//")) {
    return { externalBase: idPart };
  }
  if (currentBase && typeof currentBase === "object" && currentBase.externalBase) {
    try { return { externalBase: new URL(idPart, currentBase.externalBase).href }; }
    catch { throw new Error(`无效的 OpenAPI 3.1 $id：${rawId}`); }
  }
  let decoded;
  try { decoded = decodeURIComponent(idPart); }
  catch (error) { throw new Error(`OpenAPI 3.1 $id 编码无效：${rawId}`, { cause: error }); }
  if (/[\u0000-\u001f\\%?#:]/.test(decoded) || decoded.startsWith("//")) throw new Error(`无效的 OpenAPI 3.1 $id：${rawId}`);
  const trailingSlash = decoded.endsWith("/");
  const combined = decoded.startsWith("/")
    ? decoded.slice(1)
    : path.posix.join(baseDirectory(currentBase), decoded);
  const normalized = path.posix.normalize(combined);
  if (!normalized || normalized === ".." || normalized.startsWith("../") || path.posix.isAbsolute(normalized)) {
    throw new Error(`OpenAPI 3.1 $id 越界：${rawId}`);
  }
  return trailingSlash && normalized !== "." ? `${normalized.replace(/\/+$/, "")}/` : normalized;
}

function createExampleProcessor({ read, readRaw, resolveReference, virtualUrl, isOpenApi31 = false }) {
  const visited = new WeakMap();
  const references = new WeakMap();
  const literals = new Map();
  const marker = `docskit-literal-${randomUUID()}-`;
  const readExampleFile = typeof readRaw === "function" ? readRaw : read;

  function protect(owner, key) {
    const value = owner[key];
    if (!value || typeof value !== "object") return;
    // 示例、Link 业务数据与 x- 扩展是用户数据，先隔离于引用解析器，打包结束后按原值恢复。
    const token = `${marker}${literals.size}`;
    literals.set(token, structuredClone(value));
    owner[key] = token;
  }

  function protectExtensions(node) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    for (const key of Object.keys(node)) {
      if (key.startsWith("x-")) protect(node, key);
    }
  }

  function protectPayloads(node, kind) {
    if (kind === "example") protect(node, "value");
    if (kind === "link") {
      protect(node, "requestBody");
      // OpenAPI 3.0 校验要求 link.parameters 保持为对象，因此保护其每个参数值而非把整个对象替换成字符串。
      if (node.parameters && typeof node.parameters === "object" && !Array.isArray(node.parameters)) {
        for (const key of Object.keys(node.parameters)) protect(node.parameters, key);
      }
    }
    if (["schema", "media", "parameter"].includes(kind)) protect(node, "example");
    if (kind !== "schema") return;
    protect(node, "default");
    protect(node, "const");
    for (const key of ["examples", "enum"]) {
      if (Array.isArray(node[key])) for (let index = 0; index < node[key].length; index += 1) protect(node[key], index);
    }
  }

  async function inlineExample(node, sourcePath) {
    if (!Object.hasOwn(node, "externalValue")) return;
    try {
      if (Object.hasOwn(node, "value")) throw new Error("value 与 externalValue 不能同时设置");
      const target = resolveReference(sourcePath, node.externalValue, true);
      // 始终读取未修改的原始解析数据，避免同文件作为 schema 处理时写入的占位符污染示例。
      node.value = structuredClone(await readExampleFile(target.path));
      delete node.externalValue;
    } catch (error) {
      throw new Error(`OpenAPI externalValue 无法安全加载 ${sourcePath}：${error.message}。请改用内联 value。`, { cause: error });
    }
  }

  function resolveSchemaRef(sourcePath, basePath, reference) {
    if (reference.startsWith("#")) return resolveReference(sourcePath, reference);
    if (basePath && typeof basePath === "object" && basePath.externalBase) {
      throw new Error(`OpenAPI 3.1 schema 使用外部 $id 基准（${basePath.externalBase}），不支持解析相对引用：${reference}`);
    }
    const effectiveBase = typeof basePath === "string" && basePath
      ? (basePath.endsWith("/") ? `${basePath}_` : basePath)
      : sourcePath;
    return resolveReference(effectiveBase, reference);
  }

  async function visit(node, kind, sourcePath, basePath = sourcePath) {
    if (!node || typeof node !== "object") return;
    if (kind === "pathsMap") {
      for (const [key, child] of Object.entries(node)) {
        if (key.startsWith("x-")) protect(node, key);
        else await visit(child, "path", sourcePath, basePath);
      }
      return;
    }
    if (kind.startsWith("extMap:")) {
      const childKind = kind.slice(kind.indexOf(":") + 1);
      for (const [key, child] of Object.entries(node)) {
        if (key.startsWith("x-")) protect(node, key);
        else await visit(child, childKind, sourcePath, basePath);
      }
      return;
    }
    if (kind.startsWith("map:") || kind.startsWith("list:")) {
      const childKind = kind.slice(kind.indexOf(":") + 1);
      for (const child of Object.values(node)) await visit(child, childKind, sourcePath, basePath);
      return;
    }
    if (kind === "schema" && Array.isArray(node)) {
      for (const child of node) await visit(child, "schema", sourcePath, basePath);
      return;
    }
    const baseKey = typeof basePath === "string" ? basePath : basePath?.externalBase || "";
    const visitKey = `${kind}\0${baseKey}`;
    const kinds = visited.get(node) || new Set();
    if (kinds.has(visitKey)) return;
    kinds.add(visitKey);
    visited.set(node, kinds);

    let nextBase = basePath;
    if (kind === "schema" && isOpenApi31 && typeof node.$id === "string" && node.$id.trim()) {
      nextBase = resolveSchemaIdBase(basePath, node.$id);
    }

    if (typeof node.$ref === "string") {
      const target = references.get(node) || (kind === "schema" && isOpenApi31
        ? resolveSchemaRef(sourcePath, nextBase, node.$ref)
        : resolveReference(sourcePath, node.$ref));
      references.set(node, target);
      const document = await read(target.path);
      node.$ref = target.path === sourcePath && node.$ref.startsWith("#") ? node.$ref : `${virtualUrl(target.path)}${target.fragment}`;
      await visit(referenceValue(document, target.fragment), kind, target.path, target.path);
    }
    if (typeof node.$dynamicRef === "string") {
      const target = kind === "schema" && isOpenApi31
        ? resolveSchemaRef(sourcePath, nextBase, node.$dynamicRef)
        : resolveReference(sourcePath, node.$dynamicRef);
      if (target.path !== sourcePath) throw new Error(`暂不支持跨文件 $dynamicRef，请使用本地 $ref：${sourcePath} -> ${node.$dynamicRef}`);
    }
    if (kind === "example") await inlineExample(node, sourcePath);
    protectPayloads(node, kind);
    protectExtensions(node);
    if (kind === "callback") {
      for (const [key, child] of Object.entries(node)) if (key !== "$ref" && !key.startsWith("x-")) await visit(child, "path", sourcePath, nextBase);
    } else if (kind === "components") {
      for (const [key, childKind] of Object.entries(COMPONENTS)) {
        if (node[key] && typeof node[key] === "object") await visit(node[key], `extMap:${childKind}`, sourcePath, nextBase);
      }
    } else {
      for (const [key, childKind] of Object.entries(CHILDREN[kind] || {})) await visit(node[key], childKind, sourcePath, nextBase);
    }
  }

  function restore(value) {
    if (typeof value === "string" && literals.has(value)) return structuredClone(literals.get(value));
    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) value[key] = restore(child);
    }
    return value;
  }

  return { visit, restore };
}

module.exports = { createExampleProcessor };
