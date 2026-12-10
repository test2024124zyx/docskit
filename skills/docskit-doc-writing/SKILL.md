---
name: docskit-doc-writing
description: 仅在用户明确要求编写、修改或审校适合 DocsKit/DocKit 平台的文档时使用；用于创建符合 DocsKit 文档规则的 .md/.markdown 文档，并在该文档需求明确要求时设置 front matter 或 docs.config.json。普通 Markdown、其他文档平台、代码注释或一般配置任务不触发本 skill。
---

# DocsKit 文档编写

使用本 skill 的前提是用户明确提出 DocsKit/DocKit 平台文档目标。满足前提后，按照 DocsKit 支持的 Markdown、front matter 和站点配置规则完成文档。以项目已有文档和本 skill 的参考文件为准，不把其他 Markdown 引擎的语法默认当成 DocsKit 支持的语法。

## 触发边界

- **应当触发**：用户明确提到 DocsKit 或 DocKit，并要求编写、修改、迁移、审校或补充一篇适配该平台的文档。
- **不要触发**：用户只说“写一篇 Markdown”、只要求修改 README、指定其他文档平台，或只要求一般 JSON/站点配置而没有明确的 DocsKit 文档目标。
- 用户明确调用 `$docskit-doc-writing` 时可以使用本 skill；除此之外不要把项目目录、文件扩展名或普通 Markdown 语境当作隐式触发依据。

## 工作流程

1. **确认触发语境**：只有用户明确说出 DocsKit 或 DocKit，并提出适配该平台的文档目标时使用本 skill；没有明确平台目标时，不主动套用本 skill。
2. **检查项目上下文**：先定位文档目录、`docs.config.json`、目标文档的同级文档和项目写作风格，确认文档路径、父目录和导航位置。
3. **读取对应参考**：涉及 Markdown 语法时读取 [Markdown 参考](references/markdown.md)；涉及站点品牌、SEO、页脚、导航、排序、图标、缩进、展开方式或代码块显示时读取 [配置参考](references/configuration.md)。两者都涉及时都读取。
4. **确定文档元数据**：优先使用文件名表达稳定路径，用 front matter 表达标题、摘要、排序、图标、隐藏状态和本地 `openapi` 合同绑定。站点级配置、代码高亮和行号必须写入 `docs.config.json`，不要写进单篇文档 front matter。
5. **编写正文**：使用一个清晰的一级标题，按主题使用二级及以下标题；为命令、配置和接口给出可复制的 fenced code block；需要使用任务列表、提示框、表格、多语言代码组、数学公式、Mermaid、脚注、图片、音视频或附件时，按 [Markdown 参考](references/markdown.md) 中的规则编写；对站内文档使用相对 Markdown 链接，对图片和媒体使用相对资源路径。
6. **配置导航和站点**：只有在用户需要全局行为时修改 `docs.config.json`。导航顺序、图标优先级和站点元信息必须遵守 [配置参考](references/configuration.md) 中的规则。
7. **按清单校对**：检查 front matter 分隔线、字段类型、相对路径、标题层级、表格分隔线、代码围栏闭合和 JSON 格式；在项目根目录运行 `npm run check` 校验配置、文档链接、锚点、本地资源和 OpenAPI 合同。该检查不访问外部链接。

## 强制约束

- 只将 `.md` 或 `.markdown` 文件作为 DocsKit 文档；不要把 `docs.config.json` 写成 Markdown。
- 文档路径最多包含 5 个目录层级，站点最多加载 1000 篇 Markdown 文档；规划或交付文档集合时必须检查这两项限制。隐藏文档和超大 Markdown 文件也计入文档数量上限。
- front matter 必须位于文件第一行，使用两个 `---` 包围；使用 `title`、`description`、`order`、`icon`、`hidden`、`openapi` 六个受支持字段。`openapi` 是文档目录内的 JSON/YAML 合同路径，写法见 Markdown 参考。
- 需要站内跳转时使用 `[文字](../path/to/page.md)`；需要显示图片时使用 `![替代文字](../assets/image.png)`。不要把本地资源写成站内文档链接。
- 需要在正文展示内置图标时使用 `:icon[图标名称]`，名称必须来自配置参考中的 113 个内置图标；不要在代码块中期待它被替换。
- 标题使用 ATX（`#`）或 Setext（`===`/`---`）；硬换行在行尾使用两个空格或反斜杠，不要依赖普通换行。
- 代码必须放在三个或更多反引号或波浪号围栏中，并填写有意义的语言标识；语言名称后可用 `[标签]` 设置代码块标题，四空格缩进代码块按纯文本处理；常见语言会自动高亮，行号、复制按钮和长行换行由 `markdown.code` 配置控制；不要手写行号、`hljs-*` 类名或 HTML。
- 普通代码块中的 `code`、`plain`、`text` 和 `txt` 用于纯文本显示；`math`、`latex`、`tex` 和 `mermaid` 是特殊围栏，不按普通代码块的高亮、行号规则编写。
- 数学公式使用 `$...$`、`\(...\)`、独占一行的 `$$` 围栏或 `math`/`latex`/`tex` 代码块；Mermaid 使用 `mermaid` 代码块。不要把这两类内容写成普通代码块。
- 图片语法指向视频或音频扩展名时会渲染原生播放器；普通链接指向 PDF、Office、压缩包、CSV、TXT、JSON、XML 等下载扩展名时会作为附件。本地媒体和附件路径应位于文档目录内。
- 同一操作的多语言示例可使用 `::: code-group` 容器和围栏后的 `[标签]`；不要用手写 HTML 标签页替代它。
- 生成表格时必须提供包含至少三个连字符的分隔行；生成任务列表时使用 `- [ ]` 或 `- [x]`，标记后必须有一个空格。
- DocsKit 支持安全 HTML 白名单和常见平台语法转换，但新文档优先使用原生 Markdown；不要依赖脚本、iframe、MDX/JSX 或 Vue/React 组件运行。
- 不生成定义列表、PlantUML 特殊图表、非 Mermaid 图表、复杂块级嵌套、未验证的插件语法或其他参考文件未列出的扩展语法。
- 修改现有文档时保留用户已有内容、链接和元数据；只有用户明确要求时才调整导航排序、站点配置或文件路径。

## 写作模板

````markdown
---
title: 文档标题
description: 在导航和搜索结果中使用的一句话摘要
order: 10
icon: book-open
---

# 文档标题

用一段话说明读者完成本页内容后能得到什么。

## 前置条件

- 列出需要准备的环境或权限。

## 操作步骤

```bash
命令示例
```

## 下一步

链接到相关的 DocsKit 文档。
````

需要完整语法、块级结构、链接和资源规则时，读取 [Markdown 参考](references/markdown.md)；需要完整配置字段和 113 个图标名称时，读取 [配置参考](references/configuration.md)。右侧页面目录当前只展示二至四级标题，不要在文档中承诺一级、五级或六级标题一定出现在目录。

## 交付前清单

- 文档路径使用小写、数字和连字符等稳定命名，并符合项目既有目录结构。
- 文档路径上方的目录层级不超过 5 级，文档集合不超过 1000 篇；不要把这两个运行时固定限制写成 `docs.config.json` 字段。
- 标题、描述和文件名没有互相矛盾；同级导航的 `order` 只在确有产品顺序时设置。
- 文档内的相对链接从当前文件目录计算；本地图片路径位于文档目录范围内。
- 普通代码块语言标识、表格列数、列表类型、任务列表标记和 callout 标记均符合实际解析规则；数学公式和 Mermaid 内容使用各自的特殊围栏。
- 图片、音视频和附件路径从当前文档目录计算，扩展名与实际渲染方式匹配；不要用站内文档链接指向媒体或附件。
- 脚注引用与定义一一对应，提示框类型和代码组标签书写正确。
- `npm run check` 没有兼容回退提示，或已确认这些回退是有意的；新文档优先使用原生 Markdown 而不是依赖外部组件。
- 没有把 Markdown 原文放入 front matter，也没有把 JSON 注释或尾逗号写入 `docs.config.json`。
- 需要全局配置的字段已经写入正确的顶级对象；没有用单篇文档的 `icon` 代替全局图标策略。
- `hidden: true` 的文档不进入导航、搜索、Markdown 导出及 `llms.txt`/`llms-full.txt`；可见文档的正文和绑定的 OpenAPI 合同会被公开导出，front matter 与内部文件元数据不包含在内。
- `npm run check` 没有错误，未知字段警告已核对；首页和字节预算按配置参考中的 `home`、`limits` 设置，公网规范地址使用 `site.url`。
