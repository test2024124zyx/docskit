FROM node:24.4.1-alpine3.21

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
# 在镜像构建阶段生成客户端延迟高亮 bundle，避免运行时缺少构建脚本或写目录权限不足。
COPY build-highlight.js ./
RUN node build-highlight.js
# 在构建阶段准备 API 组件的正式卸载适配，运行容器可保持只读文件系统。
COPY build-api-renderer.js ./
RUN node build-api-renderer.js
# 复制服务端拆分模块、Markdown 解析器和媒体类型规则，保证生产镜像与源码运行链路一致。
COPY server.js server-assets.js server-cache.js server-compression.js server-config.js server-exports.js server-filesystem.js server-index.js server-lifecycle.js server-proxy.js server-seo.js server-api-policy.js ./
COPY skill-archive.js markdown.js markdown-code.js markdown-text.js markdown-compat.js media-types.js content-search.js openapi.js openapi-examples.js ./
COPY index.html theme-init.js script.js search-core.js code-block-core.js client-search.js client-navigation.js document-view.js client-reading.js client-library.js client-llm-tools.js client-viewer.js client-annotation.js client-find.js client-api.js client-api-renderer.js client-api-snippets.js client-api-headers.js client-api-view.js client-api-operations.js ./
# 样式按模块拆分在 css/ 目录，加载顺序由 index.html 固定，复制时保持目录结构。
COPY css ./css
COPY docs ./docs
COPY skills/install.md ./skills/install.md
COPY skills/docskit-doc-writing ./skills/docskit-doc-writing

USER node

EXPOSE 3000

# 就绪检查同时验证文档目录和索引是否可以读取。
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "const port = Number(process.env.PORT) || 3000; fetch('http://127.0.0.1:' + port + '/readyz').then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))"

STOPSIGNAL SIGTERM

CMD ["node", "server.js"]
