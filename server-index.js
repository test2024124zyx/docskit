"use strict";

const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { createHash } = require("node:crypto");
const { splitFrontMatter, humanizeName, firstHeading, firstParagraph } = require("./markdown");
const { createHttpError } = require("./server-filesystem");
const { apiConnectSources } = require("./server-api-policy");
const { normalizeSearchText } = require("./search-core");
const {
  MAX_MARKDOWN_BYTES, MAX_DIRECTORY_DEPTH, MAX_DOCUMENT_COUNT, MAX_DIRECTORY_WATCHERS,
  DEFAULT_INDEX_BYTES, INDEX_POLL_INTERVAL_MS, INDEX_RETRY_DELAY_MS,
  SORT_MODE_CREATED_AT, SORT_MODE_LOCALE
} = require("./server-config");

const MAX_INDEX_ROOTS = 4;
// 文件扫描并发上限：让读取等待与解析重叠，同时限制大文件同时驻留的峰值内存。
const SCAN_IO_CONCURRENCY = 16;
// 解析缓存略高于单站点文档上限，确保扫描期间不会把本次仍可见的条目挤出缓存。
const SCAN_CACHE_MAX_ENTRIES = MAX_DOCUMENT_COUNT + 100;
// 名称排序复用 Collator；带选项的 localeCompare 每次比较都会重新创建 ICU 排序器。
const NAME_COLLATOR = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

function compareNames(left, right) {
  return NAME_COLLATOR.compare(left, right);
}

function isMarkdownName(name) {
  return /\.(md|markdown)$/i.test(name);
}

function isIndexableName(name) {
  return isMarkdownName(name) || /\.(json|ya?ml)$/i.test(name);
}

function fileSourceSignature(stat) {
  return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

// 保持输入顺序的受限并发映射；任何一项抛错都会终止等待并向上传递。
async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

function creationTime(stat) {
  const candidates = [stat.birthtimeMs, stat.ctimeMs, stat.mtimeMs].map(Number);
  const timestamp = candidates.find((value) => Number.isFinite(value) && value > 0) || 0;
  return { createdAtMs: timestamp || Number.MAX_SAFE_INTEGER, createdAt: timestamp ? new Date(timestamp).toISOString() : "" };
}

function assertDirectoryDepth(depth, relativePath) {
  if (depth > MAX_DIRECTORY_DEPTH) throw createHttpError(422, `文档目录超过 ${MAX_DIRECTORY_DEPTH} 级：${relativePath || "根目录"}`);
}

function assertDocumentCount(count, relativePath) {
  if (count > MAX_DOCUMENT_COUNT) throw createHttpError(422, `Markdown 文档数量超过上限 ${MAX_DOCUMENT_COUNT} 篇，超限文件：${relativePath}`);
}

function buildIndexedDocument({ entryName, relativePath, absolutePath, fileStat, front, apiReference }) {
  const { buildSearchFields } = require("./content-search");
  const baseName = entryName.replace(/\.(markdown|md)$/i, "");
  const slash = relativePath.lastIndexOf("/");
  const parent = slash >= 0 ? relativePath.slice(0, slash).split("/").pop() : "";
  const inferredTitle = /^(readme|index)$/i.test(baseName) && parent ? humanizeName(parent) : humanizeName(entryName);
  const title = String(front.attributes.title || firstHeading(front.body) || inferredTitle);
  const fields = buildSearchFields(front.body, relativePath);
  let apiRevision = "";
  if (apiReference) {
    const apiText = JSON.stringify(apiReference.spec);
    // 契约独立于 Markdown 更新，缓存版本必须包含已打包契约本身。
    apiRevision = createHash("sha256").update(apiText).digest("hex");
    fields.searchText += `\n${apiReference.title}\n${apiText}`;
    fields.sections.push({ id: "", title: apiReference.title, text: apiReference.title, code: apiText });
  }
  let updatedAtMs = Number(fileStat.mtimeMs);
  if (!Number.isFinite(updatedAtMs)) updatedAtMs = fileStat.mtime instanceof Date ? fileStat.mtime.getTime() : 0;
  if (Array.isArray(apiReference?.dependencies)) {
    for (const dependency of apiReference.dependencies) {
      const dependencyMtime = Number(dependency?.mtimeMs);
      if (Number.isFinite(dependencyMtime) && dependencyMtime > updatedAtMs) updatedAtMs = dependencyMtime;
    }
  }
  const updatedAt = Number.isFinite(updatedAtMs) && updatedAtMs > 0
    ? new Date(updatedAtMs).toISOString()
    : fileStat.mtime.toISOString();
  const document = {
    type: "file", path: relativePath, title,
    description: String(front.attributes.description || firstParagraph(front.body) || ""),
    order: typeof front.attributes.order === "number" ? front.attributes.order : Number.MAX_SAFE_INTEGER,
    icon: front.attributes.icon || "", hidden: false,
    body: front.body, ...fields,
    ...(apiReference ? { apiReference } : {}),
    searchText: normalizeSearchText(`${title}\n${relativePath}\n${fields.searchText}`),
    updatedAt, ...creationTime(fileStat),
    cacheKey: `${path.resolve(absolutePath)}:${fileStat.size}:${fileStat.mtimeMs}:${fileStat.ctimeMs}:${apiRevision}`
  };
  // 浏览器也校验目标来源，保证不支持 _headers 的静态托管遵循相同约束。
  if (apiReference) apiReference.connectSources = apiConnectSources([document]);
  const documentBytes = Buffer.byteLength(JSON.stringify(document));
  return { document, documentBytes };
}

async function scanDocuments(docsDir, options = {}) {
  const documents = [];
  const directories = new Set();
  const directoryMetadata = new Map();
  const signatureParts = [];
  const maxBytes = options.maxBytes ?? DEFAULT_INDEX_BYTES;
  const cache = options.cache instanceof Map ? options.cache : null;
  const includeSnapshot = options.includeSnapshot === true;
  const snapshotFiles = includeSnapshot ? [] : null;
  const seenCachePaths = new Set();
  let documentCount = 0;
  let contentBytes = 0;

  // 缓存只保存扫描所需的最小字段；文档对象在索引和缓存之间共享，不会重复解析。
  function remember(relativePath, entry) {
    if (!cache) return;
    cache.delete(relativePath);
    cache.set(relativePath, entry);
    // 只淘汰本次扫描不再可见的旧条目，避免把仍可复用的文档挤出缓存。
    while (cache.size > SCAN_CACHE_MAX_ENTRIES) {
      let evicted = false;
      for (const key of cache.keys()) {
        if (seenCachePaths.has(key)) continue;
        cache.delete(key);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  async function dependenciesMatch(dependencies) {
    if (!dependencies?.length) return true;
    const matches = await Promise.all(dependencies.map(async (dependency) => {
      try {
        const dependencyPath = path.join(docsDir, ...String(dependency.path || "").split("/"));
        const stat = await fsp.lstat(dependencyPath);
        return stat.isFile() && !stat.isSymbolicLink()
          && stat.size === dependency.size
          && stat.mtimeMs === dependency.mtimeMs
          && (dependency.ctimeMs === undefined || stat.ctimeMs === dependency.ctimeMs);
      } catch { return false; }
    }));
    return matches.every(Boolean);
  }

  async function buildEntry(record, raw) {
    const { entry, relativePath, absolutePath, fileStat } = record;
    const sourceSignature = fileSourceSignature(fileStat);
    const front = splitFrontMatter(raw);
    if (front.attributes.hidden === true) {
      return { sourceSignature, dependencies: [], hidden: true };
    }
    const apiReference = front.attributes.openapi
      ? await require("./openapi").loadApiReference(docsDir, relativePath, front.attributes.openapi) : null;
    const { document, documentBytes } = buildIndexedDocument({
      entryName: entry.name, relativePath, absolutePath, fileStat, front, apiReference
    });
    return {
      sourceSignature,
      dependencies: apiReference?.dependencies || [],
      document,
      documentBytes
    };
  }

  async function processRecords(records) {
    for (let start = 0; start < records.length; start += SCAN_IO_CONCURRENCY) {
      const chunk = records.slice(start, start + SCAN_IO_CONCURRENCY);
      const cachedEntries = await Promise.all(chunk.map(async (record) => {
        if (includeSnapshot) return null;
        const entry = cache?.get(record.relativePath);
        if (!entry || entry.sourceSignature !== fileSourceSignature(record.fileStat)) return null;
        if (!entry.hidden && (!entry.document || !Number.isFinite(entry.documentBytes))) return null;
        return await dependenciesMatch(entry.dependencies) ? entry : null;
      }));
      const resolved = await mapWithConcurrency(chunk, SCAN_IO_CONCURRENCY, async (record, index) => {
        if (cachedEntries[index]) return { entry: cachedEntries[index] };
        try {
          return { raw: await fsp.readFile(record.absolutePath, "utf8") };
        } catch (error) {
          return { error };
        }
      });
      for (let index = 0; index < chunk.length; index += 1) {
        const record = chunk[index];
        let entry = cachedEntries[index];
        const raw = resolved[index]?.raw;
        if (!entry) {
          const result = resolved[index];
          if (result.error) {
            if (result.error.code === "ENOENT") continue;
            throw result.error;
          }
          entry = await buildEntry(record, raw);
          remember(record.relativePath, entry);
        }
        if (snapshotFiles) {
          snapshotFiles.push({
            path: record.relativePath,
            file: record.absolutePath,
            raw,
            oversized: false,
            hidden: Boolean(entry.hidden),
            document: entry.document || null,
            documentBytes: entry.documentBytes || 0
          });
        }
        if (entry.hidden) continue;
        contentBytes += entry.documentBytes;
        if (contentBytes > maxBytes) {
          throw createHttpError(422, `文档索引超过内容字节预算（当前累计 ${contentBytes} 字节，上限 ${maxBytes} 字节，按序列化索引对象含 OpenAPI 契约与检索字段计算）`);
        }
        documents.push(entry.document);
      }
    }
  }

  async function processFileEntries(entries, directory, prefix) {
    if (!entries.length) return;
    const stats = await mapWithConcurrency(entries, SCAN_IO_CONCURRENCY, async (entry) => {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = path.join(directory, entry.name);
      try {
        return { entry, relativePath, absolutePath, fileStat: await fsp.lstat(absolutePath) };
      } catch (error) {
        return { entry, relativePath, absolutePath, error };
      }
    });
    const records = [];
    // 先按目录内的稳定顺序完成计数和原始字节预算检查，再并发读取，报错位置保持确定。
    let pendingRawBytes = 0;
    for (const result of stats) {
      if (result.error) {
        if (result.error.code === "ENOENT") continue;
        throw result.error;
      }
      const { entry, relativePath, absolutePath, fileStat } = result;
      if (!fileStat.isFile() || fileStat.isSymbolicLink()) continue;
      signatureParts.push(`f:${relativePath}:${fileStat.size}:${fileStat.mtimeMs}:${fileStat.ctimeMs}`);
      if (!isMarkdownName(entry.name)) continue;
      assertDocumentCount(++documentCount, relativePath);
      if (fileStat.size > MAX_MARKDOWN_BYTES) {
        if (snapshotFiles) snapshotFiles.push({ path: relativePath, file: absolutePath, raw: "", oversized: true, hidden: false, document: null, documentBytes: 0 });
        continue;
      }
      if (contentBytes + pendingRawBytes + fileStat.size > maxBytes) {
        throw createHttpError(422, `文档索引超过内容字节预算（当前累计超过上限 ${maxBytes} 字节，按序列化索引对象含 OpenAPI 契约与检索字段计算）`);
      }
      pendingRawBytes += fileStat.size;
      const baseName = entry.name.replace(/\.(markdown|md)$/i, "");
      const parent = prefix ? prefix.split("/").pop() : "";
      seenCachePaths.add(relativePath);
      records.push({ entry, relativePath, absolutePath, fileStat, baseName, parent });
    }
    await processRecords(records);
  }

  async function walk(directory, prefix, depth) {
    assertDirectoryDepth(depth, prefix);
    let entries;
    let directoryStat;
    try {
      [entries, directoryStat] = await Promise.all([fsp.readdir(directory, { withFileTypes: true }), fsp.lstat(directory)]);
    } catch (error) {
      if (error.code === "ENOENT" && depth > 0) return;
      throw error;
    }
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
      if (depth === 0) throw createHttpError(422, "文档根目录必须是普通目录");
      return;
    }
    directories.add(directory);
    directoryMetadata.set(prefix, creationTime(directoryStat));
    signatureParts.push(`d:${prefix}:${directoryStat.size}:${directoryStat.mtimeMs}:${directoryStat.ctimeMs}`);
    entries.sort((left, right) => left.isDirectory() !== right.isDirectory() ? (left.isDirectory() ? -1 : 1) : compareNames(left.name, right.name));
    const fileEntries = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.isSymbolicLink()) continue;
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { await walk(path.join(directory, entry.name), relativePath, depth + 1); continue; }
      if (!isIndexableName(entry.name)) continue;
      fileEntries.push(entry);
    }
    // 目录始终排在文件之前，因此这里先处理完子目录再读取当前目录文件，保持原有深度优先顺序。
    await processFileEntries(fileEntries, directory, prefix);
  }

  await walk(docsDir, "", 0);
  if (cache) {
    for (const key of cache.keys()) {
      if (!seenCachePaths.has(key)) cache.delete(key);
    }
  }
  // 在替换有效索引之前校验浏览器权限，坏服务器声明不会破坏已发布页面。
  const connectSources = apiConnectSources(documents);
  return {
    documents,
    directories,
    directoryMetadata,
    contentBytes,
    connectSources,
    filesystemSignature: signatureParts.sort().join("|"),
    ...(includeSnapshot ? { snapshot: { files: snapshotFiles } } : {})
  };
}

async function scanFilesystemSignature(docsDir) {
  const signatureParts = [];
  let documentCount = 0;
  async function walk(directory, prefix, depth) {
    assertDirectoryDepth(depth, prefix);
    let entries;
    let directoryStat;
    try {
      [entries, directoryStat] = await Promise.all([fsp.readdir(directory, { withFileTypes: true }), fsp.lstat(directory)]);
    } catch (error) {
      if (error.code === "ENOENT" && depth > 0) return;
      throw error;
    }
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
      if (depth === 0) throw createHttpError(422, "文档根目录必须是普通目录");
      return;
    }
    signatureParts.push(`d:${prefix}:${directoryStat.size}:${directoryStat.mtimeMs}:${directoryStat.ctimeMs}`);
    entries.sort((left, right) => left.isDirectory() !== right.isDirectory() ? (left.isDirectory() ? -1 : 1) : compareNames(left.name, right.name));
    const fileEntries = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.isSymbolicLink()) continue;
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { await walk(path.join(directory, entry.name), relativePath, depth + 1); continue; }
      if (!isIndexableName(entry.name)) continue;
      fileEntries.push(entry);
    }
    const results = await mapWithConcurrency(fileEntries, SCAN_IO_CONCURRENCY, async (entry) => {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      try { return { entry, relativePath, stat: await fsp.lstat(path.join(directory, entry.name)) }; }
      catch (error) { return { entry, relativePath, error }; }
    });
    for (const result of results) {
      if (result.error) {
        if (result.error.code === "ENOENT") continue;
        throw result.error;
      }
      if (!result.stat.isFile() || result.stat.isSymbolicLink()) continue;
      signatureParts.push(`f:${result.relativePath}:${result.stat.size}:${result.stat.mtimeMs}:${result.stat.ctimeMs}`);
      if (isMarkdownName(result.entry.name)) assertDocumentCount(++documentCount, result.relativePath);
    }
  }
  await walk(docsDir, "", 0);
  return signatureParts.sort().join("|");
}

function createDocumentIndexState(docsDir) {
  return {
    docsDir, documents: [], directoryMetadata: new Map(), dirty: true, revision: 0,
    promise: null, scanBudget: null, closed: false, watchers: new Map(), watchUnavailable: false, watchWarningShown: false,
    filesystemSignature: "", lastSignatureCheckAt: 0, published: false, error: null,
    retryAt: 0, maxBytes: DEFAULT_INDEX_BYTES, contentBytes: 0, connectSources: [],
    documentCache: new Map()
  };
}

function createDocumentIndexStore(options = {}) {
  const states = new Map();
  const scan = options.scan || scanDocuments;
  const signature = options.signature || scanFilesystemSignature;
  const now = options.now || Date.now;
  const watch = options.watch || ((...args) => fs.watch(...args));
  const pollIntervalMs = options.pollIntervalMs ?? INDEX_POLL_INTERVAL_MS;
  // 目录监听正常时降低兜底签名扫描频率；未显式配置时保持原有轮询语义。
  const relaxedPollIntervalMs = options.relaxedPollIntervalMs ?? pollIntervalMs;
  const retryDelayMs = options.retryDelayMs ?? INDEX_RETRY_DELAY_MS;
  const invalidate = () => options.onInvalidate?.();
  function isActiveState(state) {
    return Boolean(state) && !state.closed && states.get(state.docsDir) === state;
  }
  function markDocumentIndexDirty(state) {
    if (!state || state.closed) return;
    state.dirty = true;
    state.revision++;
    invalidate();
  }
  function syncDirectoryWatchers(state, directories) {
    if (state.closed) return false;
    const active = new Set(Array.from(directories, (directory) => path.resolve(directory)));
    const selected = active.size > MAX_DIRECTORY_WATCHERS ? new Set([path.resolve(state.docsDir)]) : active;
    let unavailable = active.size > MAX_DIRECTORY_WATCHERS;
    for (const directory of selected) {
      if (state.closed) return false;
      if (state.watchers.has(directory)) continue;
      try {
        const watcher = watch(directory, { persistent: false }, () => {
          if (!isActiveState(state)) return;
          markDocumentIndexDirty(state);
        });
        if (state.closed) {
          watcher.close();
          return false;
        }
        watcher.on("error", () => {
          watcher.close();
          state.watchers.delete(directory);
          if (!isActiveState(state)) return;
          state.watchUnavailable = true;
          markDocumentIndexDirty(state);
        });
        state.watchers.set(directory, watcher);
      } catch { unavailable = true; }
    }
    for (const [directory, watcher] of state.watchers) {
      if (selected.has(directory)) continue;
      watcher.close();
      state.watchers.delete(directory);
    }
    state.watchUnavailable = unavailable;
    return active.size > 0;
  }
  function result(state) {
    return {
      documents: state.documents, directoryMetadata: state.directoryMetadata,
      health: state.error ? {
        status: "degraded", error: { code: state.error.statusCode || 503, message: state.error.publicMessage || "索引更新失败，正在使用上一份有效索引" },
        retryAt: new Date(state.retryAt).toISOString()
      } : { status: "ready" },
      contentBytes: state.contentBytes, connectSources: state.connectSources
    };
  }
  function closeState(state) {
    if (!state) return;
    state.closed = true;
    for (const watcher of state.watchers.values()) watcher.close();
    state.watchers.clear();
    state.documentCache?.clear();
  }
  async function getDocumentIndex(docsDir, settings = {}) {
    const cacheKey = path.resolve(docsDir);
    const maxBytes = settings.maxBytes ?? DEFAULT_INDEX_BYTES;
    while (true) {
      let state = states.get(cacheKey);
      if (!state) {
        state = createDocumentIndexState(cacheKey);
        states.set(cacheKey, state);
        while (states.size > MAX_INDEX_ROOTS) {
          const oldest = states.keys().next().value;
          closeState(states.get(oldest));
          states.delete(oldest);
        }
      }
      if (state.maxBytes !== maxBytes) {
        state.maxBytes = maxBytes;
        state.retryAt = 0;
        markDocumentIndexDirty(state);
      }
      if (state.promise) {
        // 相同预算的并发请求共享同一次扫描；预算变化时等待旧扫描结束，再按新预算重新评估。
        if (state.scanBudget === maxBytes) return state.promise;
        await state.promise.catch(() => {});
        continue;
      }
      if (state.error && now() < state.retryAt) {
        if (!state.published) throw state.error;
        return result(state);
      }
      // 监听器完整覆盖目录时依靠事件即时失效，签名扫描仅作低频兜底；
      // 监听缺失时（数量超限或平台不支持）恢复基础频率，避免更新延迟。
      const signatureInterval = state.watchUnavailable ? pollIntervalMs : relaxedPollIntervalMs;
      if (!state.dirty && now() - state.lastSignatureCheckAt < signatureInterval) return result(state);
      const revision = state.revision;
      const scanBudget = state.maxBytes;
      state.scanBudget = scanBudget;
      const scanPromise = (async () => {
        try {
          if (!state.dirty) {
            state.lastSignatureCheckAt = now();
            const nextSignature = await signature(state.docsDir);
            if (!isActiveState(state)) return result(state);
            if (nextSignature === state.filesystemSignature && scanBudget === state.maxBytes) return result(state);
            state.dirty = true;
            invalidate();
          }
          const next = await scan(state.docsDir, { maxBytes: scanBudget, cache: state.documentCache });
          // 状态已被淘汰或关闭，禁止发布结果或安装残留监听器。
          if (!isActiveState(state)) {
            return {
              documents: next.documents,
              directoryMetadata: next.directoryMetadata,
              health: { status: "ready" },
              contentBytes: next.contentBytes || 0,
              connectSources: next.connectSources || []
            };
          }
          // 扫描期间预算发生变化：不把过期预算的结果发布为当前有效快照，交由最新预算请求重建。
          if (scanBudget !== state.maxBytes) {
            state.dirty = true;
            return {
              documents: next.documents,
              directoryMetadata: next.directoryMetadata,
              health: { status: "ready" },
              contentBytes: next.contentBytes || 0,
              connectSources: next.connectSources || []
            };
          }
          state.documents = next.documents;
          state.directoryMetadata = next.directoryMetadata;
          state.filesystemSignature = next.filesystemSignature;
          state.contentBytes = next.contentBytes || 0;
          state.connectSources = next.connectSources || [];
          state.lastSignatureCheckAt = now();
          state.published = true;
          state.error = null;
          state.retryAt = 0;
          invalidate();
          const watching = syncDirectoryWatchers(state, next.directories);
          state.dirty = !watching || state.revision !== revision;
          return result(state);
        } catch (error) {
          if (!isActiveState(state)) throw error;
          if (scanBudget !== state.maxBytes) {
            state.dirty = true;
            throw error;
          }
          state.error = error;
          state.retryAt = now() + retryDelayMs;
          state.dirty = true;
          invalidate();
          if (!state.published) throw error;
          return result(state);
        } finally {
          if (state.promise === scanPromise) {
            state.promise = null;
            state.scanBudget = null;
          }
        }
      })();
      state.promise = scanPromise;
      return scanPromise;
    }
  }
  function closeDocumentIndexWatchers() {
    for (const state of states.values()) closeState(state);
    states.clear();
  }
  return { states, getDocumentIndex, markDocumentIndexDirty, syncDirectoryWatchers, closeDocumentIndexWatchers };
}

function normalizeNavigationSortMode(value) {
  const aliases = {
    created: SORT_MODE_CREATED_AT,
    creation: SORT_MODE_CREATED_AT,
    creationTime: SORT_MODE_CREATED_AT,
    name: SORT_MODE_LOCALE,
    title: SORT_MODE_LOCALE,
    localeCompare: SORT_MODE_LOCALE
  };
  const normalized = aliases[value] || value;
  return normalized === SORT_MODE_LOCALE ? SORT_MODE_LOCALE : SORT_MODE_CREATED_AT;
}

function firstTreeFilePath(nodes) {
  const stack = Array.isArray(nodes) ? [...nodes].reverse() : [];
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if (node.type === "file") return node.path;
    if (node.type === "directory" && Array.isArray(node.children)) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push(node.children[index]);
      }
    }
  }
  return "";
}

function firstNavigationDocument(documents, config = {}, directoryMetadata = new Map()) {
  const root = { type: "directory", path: "", title: "", children: [] };
  const foldersByPath = new Map();
  const sortMode = normalizeNavigationSortMode(config.sidebar?.sort);
  for (const document of documents) {
    const segments = String(document.path || "").split("/");
    let current = root;
    let folderPath = "";
    for (let index = 0; index < segments.length - 1; index += 1) {
      folderPath = folderPath ? `${folderPath}/${segments[index]}` : segments[index];
      let folder = foldersByPath.get(folderPath);
      if (!folder) {
        const metadata = directoryMetadata instanceof Map ? directoryMetadata.get(folderPath) : null;
        folder = {
          type: "directory",
          path: folderPath,
          title: humanizeName(segments[index]),
          order: Number.MAX_SAFE_INTEGER,
          createdAtMs: Number.isFinite(metadata?.createdAtMs) ? metadata.createdAtMs : Number.MAX_SAFE_INTEGER,
          children: []
        };
        foldersByPath.set(folderPath, folder);
        current.children.push(folder);
      }
      current = folder;
    }
    current.children.push({
      type: "file",
      path: document.path,
      title: String(document.title || humanizeName(segments[segments.length - 1] || "")),
      order: typeof document.order === "number" ? document.order : Number.MAX_SAFE_INTEGER,
      createdAtMs: Number.isFinite(document.createdAtMs) ? document.createdAtMs : Number.MAX_SAFE_INTEGER
    });
  }
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    node.children.sort((left, right) => {
      if (left.order !== right.order) return left.order - right.order;
      if (left.type !== right.type) return left.type === "directory" ? -1 : 1;
      if (sortMode === SORT_MODE_CREATED_AT && left.createdAtMs !== right.createdAtMs) return left.createdAtMs - right.createdAtMs;
      return compareNames(left.title, right.title);
    });
    for (const child of node.children) {
      if (child.type === "directory") pending.push(child);
    }
  }
  const firstPath = firstTreeFilePath(root.children);
  return documents.find((document) => document.path === firstPath) || documents[0];
}

function preferredDocument(documents, config = {}, options = {}) {
  const visible = Array.isArray(documents) ? documents.filter((document) => !document.hidden) : [];
  if (config.home) {
    const selected = visible.find((document) => document.path === config.home);
    if (!selected) throw createHttpError(422, `首页文档不存在：${config.home}`);
    return selected;
  }
  const rootIndex = visible.find((document) => /^index\.(md|markdown)$/i.test(document.path));
  if (rootIndex) return rootIndex;
  const rootReadme = visible.find((document) => /^readme\.(md|markdown)$/i.test(document.path));
  if (rootReadme) return rootReadme;
  if (!visible.length) return undefined;
  const tree = Array.isArray(options) ? options : (Array.isArray(options?.tree) ? options.tree : null);
  if (tree) {
    const firstPath = firstTreeFilePath(tree);
    if (firstPath) {
      const matched = visible.find((document) => document.path === firstPath);
      if (matched) return matched;
    }
  }
  return firstNavigationDocument(visible, config, options?.directoryMetadata);
}

module.exports = {
  compareNames, creationTime, assertDirectoryDepth, assertDocumentCount, buildIndexedDocument, scanDocuments,
  scanFilesystemSignature, createDocumentIndexState, createDocumentIndexStore, preferredDocument
};
