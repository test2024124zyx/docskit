---
title: 编写文档
description: 使用 DocsKit 支持的 Markdown 语法、front matter 和站内链接编写文档，每一项语法都配有源码与预览。
order: 1
icon: pencil-line
---

# 编写文档

DocsKit 文档使用 `.md` 或 `.markdown` 文件编写。每篇文档建议保留一个一级标题，用二级标题划分主要章节，用三级标题组织步骤或细节。页面右侧目录展示二至四级标题。

下面按语法类别给出源码和实际渲染预览。源码块里的写法可以直接复制到文档中使用。

## 文件与标题

文档文件放在配置的文档目录或其子目录中。目录会成为侧边栏分组，文件会成为导航项。文件标题按以下顺序确定：front matter 的 `title`、正文中的第一个标题、文件名推导出的标题。

文件名建议使用小写字母、数字和连字符，例如 `guides/writing-docs.md`。`README.md` 和 `index.md` 在子目录中会使用父目录名称作为默认标题。

## 使用 front matter

front matter 必须从文件第一行开始，用两行单独的 `---` 包围。支持以下字段：

| 字段 | 类型 | 用途 |
| --- | --- | --- |
| `title` | 字符串 | 覆盖文档标题 |
| `description` | 字符串 | 设置摘要 |
| `order` | 数字 | 设置同级导航顺序 |
| `icon` | 字符串 | 设置文档图标 |
| `hidden` | 布尔值 | 使用 `true` 隐藏文档 |
| `openapi` | 字符串 | 绑定本地 OpenAPI JSON 或 YAML 文件，见 [OpenAPI 与在线调试](openapi.md) |

```md
---
title: 组件规范
description: 组件的使用方式与设计约束
order: 2
icon: blocks
hidden: false
---

# 组件规范
```

配置文件中的路径图标和类型默认图标优先于 front matter 的 `icon`。`hidden: true` 的文档不会出现在导航和站内搜索中。

## 标题与段落

支持一级到六级 ATX 标题，也支持用下划线或连字符标记的 Setext 一级、二级标题。段落之间用空行分隔；行尾两个空格或反斜杠会产生硬换行。

````markdown
# 一级标题
## 二级标题
### 三级标题
#### 四级标题
##### 五级标题
###### 六级标题

Setext 一级标题
===============

Setext 二级标题
---------------

段落之间用空行分隔。行尾输入两个空格  
可以产生硬换行；行尾反斜杠\
也可以换行。
````

预览（为避免影响本文目录，这里使用五级和六级标题；一级标题通常用于文档标题）：

##### 五级标题预览

###### 六级标题预览

Setext 二级标题预览
-------------------

段落之间用空行分隔。行尾输入两个空格  
可以产生硬换行；行尾反斜杠\
也可以换行。

## 文本样式

支持粗体、斜体、粗斜体、删除线和行内代码，也支持用反斜杠转义 Markdown 符号。行内代码中的内容不会继续解析。

````markdown
**粗体**、*斜体*、***粗斜体***、~~删除线~~、`行内代码`。

\*转义后不再斜体\*，行内代码中的 `$E=mc^2$` 也不会渲染公式。
````

预览：

**粗体**、*斜体*、***粗斜体***、~~删除线~~、`行内代码`。

\*转义后不再斜体\*，行内代码中的 `$E=mc^2$` 也不会渲染公式。

## 列表

支持无序列表、有序列表、嵌套列表和任务列表。有序列表可以从非 1 的数字开始。任务列表使用 `[x]` 或 `[ ]` 标记，标记后需要一个空格。

````markdown
- 无序列表项
- 第二项

1. 有序列表项
2. 第二项

3. 从三开始
4. 第四项

- 父项
  - 子项
    - 孙项

- [x] 已完成
- [ ] 待办
````

预览：

- 无序列表项
- 第二项

1. 有序列表项
2. 第二项

3. 从三开始
4. 第四项

- 父项
  - 子项
    - 孙项

- [x] 已完成
- [ ] 待办

## 链接

支持行内链接、引用式链接、自动链接、站内文档链接和标题锚点。引用式定义行不会显示在正文中；标题会生成可直接跳转的锚点。

````markdown
[安装与启动](../getting-started/installation.md "安装指南")

[安装指南][guide]、[安装指南] 和 [安装指南][] 都是引用式链接。

[GitHub 仓库](https://github.com/test2024124zyx/docskit)

<https://github.com/test2024124zyx/docskit>
<docs@example.com>
https://github.com/test2024124zyx/docskit

[跳转到“标题与段落”](#标题与段落)

[guide]: ../getting-started/installation.md "安装与启动"
[安装指南]: ../getting-started/installation.md "安装与启动"
````

预览：

[安装与启动](../getting-started/installation.md "安装指南")

[安装指南][guide]、[安装指南] 和 [安装指南][] 都是引用式链接。

[GitHub 仓库](https://github.com/test2024124zyx/docskit)

<https://github.com/test2024124zyx/docskit>
<docs@example.com>
https://github.com/test2024124zyx/docskit

[跳转到“标题与段落”](#标题与段落)

[guide]: ../getting-started/installation.md "安装与启动"
[安装指南]: ../getting-started/installation.md "安装与启动"

外部链接会在新标签页打开。站内文档使用相对路径并保留 `.md` 或 `.markdown` 扩展名。裸 URL 会自动转成链接，末尾的常见标点不会包含在地址中。

## 图片与媒体

图片使用标准 Markdown 图片语法。当图片地址指向视频或音频扩展名时，会自动渲染为浏览器原生播放器；其他图片可以点击打开沉浸式查看器。

````markdown
![DocsKit 演示图片](../demo.png "DocsKit 演示图片")

![引用式图片][logo]

![演示视频](../demo.mp4)

![背景音乐](../demo.mp3)

[logo]: ../demo.png "引用式图片"
````

预览：

![DocsKit 演示图片](../demo.png "DocsKit 演示图片")

![引用式图片][logo]

![演示视频](../demo.mp4)

![背景音乐](../demo.mp3)

[logo]: ../demo.png "引用式图片"

支持的视频扩展名包括 `.mp4`、`.webm`、`.ogv`、`.mov`、`.m4v` 和 `.avi`；支持的音频扩展名包括 `.mp3`、`.wav`、`.ogg`、`.oga`、`.m4a`、`.aac`、`.flac` 和 `.weba`。

## 代码

支持反引号或波浪号围栏代码块，也可以使用四个空格缩进代码块。围栏后可以写语言名称，并用方括号指定代码块标签。

````markdown
```js [示例]
function greet(name) {
  return `Hello, ${name}`;
}
```

~~~text
波浪号围栏与反引号围栏等价。
~~~

    四个空格缩进的代码块。
````

预览：

```js [示例]
function greet(name) {
  return `Hello, ${name}`;
}
```

~~~text
波浪号围栏与反引号围栏等价。
~~~

    四个空格缩进的代码块。

常见语言会在服务端安全高亮，未知语言按纯文本显示。代码块默认显示行号和复制按钮，并支持折叠与全屏查看；行号、高亮、复制按钮和长行换行可以通过 `markdown.code` 配置控制，详见[配置文件](../api/configuration.md)。

## 表格

表格使用竖线分隔列，第二行使用冒号控制对齐。单元格支持行内格式，竖线可以用 `\|` 转义。

````markdown
| 左对齐 | 居中 | 右对齐 |
| :--- | :---: | ---: |
| 普通文本 | **加粗** | `行内代码` |
| 竖线转义 | a \| b | [安装文档](../getting-started/installation.md) |
````

预览：

| 左对齐 | 居中 | 右对齐 |
| :--- | :---: | ---: |
| 普通文本 | **加粗** | `行内代码` |
| 竖线转义 | a \| b | [安装文档](../getting-started/installation.md) |

表格在窄屏上会保留独立横向滚动区域，不会撑破正文布局。

## 引用与提示框

普通引用使用 `>`。在引用第一行写 `[!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]` 或 `[!CAUTION]` 会渲染为提示框，类型不区分大小写。

````markdown
> 普通引用，可以包含 **行内格式**。
>
> 引用可以分成多段。

> [!NOTE]
> 提示内容。

> [!TIP]
> 建议内容。

> [!IMPORTANT]
> 重要内容。

> [!WARNING]
> 警告内容。

> [!CAUTION]
> 注意内容。
````

预览：

> 普通引用，可以包含 **行内格式**。
>
> 引用可以分成多段。

> [!NOTE]
> 提示内容。

> [!TIP]
> 建议内容。

> [!IMPORTANT]
> 重要内容。

> [!WARNING]
> 警告内容。

> [!CAUTION]
> 注意内容。

`NOTE` 显示为“提示”，`TIP` 显示为“建议”，`IMPORTANT` 显示为“重要”；`WARNING` 和 `CAUTION` 使用醒目的注意样式。

## 分割线与脚注

三个或更多 `-`、`*`、`_` 组成水平分割线。脚注由正文引用和独立定义组成，定义行不会显示在正文中，脚注内容会汇总到页面底部。

````markdown
---

正文中的数字脚注[^1]和命名脚注[^note]。

[^1]: 这是数字脚注的内容。

[^note]: 命名脚注支持多行，
  第二行需要缩进。
````

预览：

---

正文中的数字脚注[^1]和命名脚注[^note]。

[^1]: 这是数字脚注的内容。

[^note]: 命名脚注支持多行，
  第二行需要缩进。

`---` 需要单独一行，并在前后留出空行；紧贴文字时可能被识别为 Setext 标题。

## 数学公式

支持行内公式、`$$` 块级公式，以及 `math`、`latex`、`tex` 代码块。公式在服务端由 KaTeX 渲染，页面只加载公式样式，不依赖客户端脚本。

````markdown
行内公式 $E=mc^2$ 与 `\(E=mc^2\)` 等价。

$$
\sum_{i=1}^{n} i = \frac{n(n+1)}{2}
$$

```math
f(x) = \int_{-\infty}^{\infty} \hat{f}(\xi)\,e^{2\pi i \xi x}\,d\xi
```
````

预览：

行内公式 $E=mc^2$ 与 \(E=mc^2\) 等价。

$$
\sum_{i=1}^{n} i = \frac{n(n+1)}{2}
$$

```math
f(x) = \int_{-\infty}^{\infty} \hat{f}(\xi)\,e^{2\pi i \xi x}\,d\xi
```

公式解析失败时会显示转义后的原文，不会执行输入内容。

## Mermaid 图表

`mermaid` 代码块会在浏览器加载 Mermaid 后渲染；渲染完成的图表支持点击放大、缩放、旋转和下载 SVG。脚本加载失败或图表语法错误时，页面保留原始代码块。

````markdown
```mermaid
graph TD
  A[开始] --> B[完成]
```
````

预览：

```mermaid
graph TD
  A[开始] --> B[完成]
```

下面是一个包含子图、条件分支和自定义样式的综合示例：

````markdown
```mermaid
flowchart LR
  subgraph Client[客户端]
    Browser[浏览器]
    Cache[(本地缓存)]
  end
  subgraph Gateway[接入层]
    LB[负载均衡]
    Auth{鉴权通过?}
  end
  subgraph Service[文档服务]
    Index[索引服务]
    Render[渲染服务]
    Store[(文档存储)]
  end
  Browser -->|请求文档| LB
  LB --> Auth
  Auth -->|否| Reject[返回 401]
  Auth -->|是| Index
  Index --> Store
  Index --> Render
  Render --> Cache
  Cache --> Browser
  Reject --> Browser
  classDef store fill:#eef2ff,stroke:#6b7cff,color:#1f2a44
  classDef decision fill:#fff7e6,stroke:#d97706,color:#7c4a03
  class Store,Cache store
  class Auth decision
```
````

预览：

```mermaid
flowchart LR
  subgraph Client[客户端]
    Browser[浏览器]
    Cache[(本地缓存)]
  end
  subgraph Gateway[接入层]
    LB[负载均衡]
    Auth{鉴权通过?}
  end
  subgraph Service[文档服务]
    Index[索引服务]
    Render[渲染服务]
    Store[(文档存储)]
  end
  Browser -->|请求文档| LB
  LB --> Auth
  Auth -->|否| Reject[返回 401]
  Auth -->|是| Index
  Index --> Store
  Index --> Render
  Render --> Cache
  Cache --> Browser
  Reject --> Browser
  classDef store fill:#eef2ff,stroke:#6b7cff,color:#1f2a44
  classDef decision fill:#fff7e6,stroke:#d97706,color:#7c4a03
  class Store,Cache store
  class Auth decision
```

## 内置图标

在普通 Markdown 文本中使用 `:icon[图标名称]` 展示内置图标。图标名称必须来自[配置文件](../api/configuration.md)中的内置图标清单；写在代码块或行内代码中的标记会保持原样。

````markdown
安装命令 :icon[download]，发布文档 :icon[rocket]。
````

预览：

安装命令 :icon[download]，发布文档 :icon[rocket]。

## 多语言代码组

把同一操作的不同语言实现放在 `::: code-group` 容器内。代码围栏后的方括号设置标签；切换语言后，其他代码组会优先使用相同语言。键盘方向键、Home 和 End 可以选择标签。

````markdown
::: code-group request
```bash [cURL]
curl --get --data-urlencode 'q=安装' http://localhost:3000/api/search
```
```javascript [JavaScript]
const response = await fetch('/api/search?q=安装');
const result = await response.json();
```
:::
````

预览：

::: code-group request
```bash [cURL]
curl --get --data-urlencode 'q=安装' http://localhost:3000/api/search
```
```javascript [JavaScript]
const response = await fetch('/api/search?q=安装');
const result = await response.json();
```
:::

代码块内的接口路径、请求头和错误码也能被全文搜索检索，搜索结果会定位到对应章节。

## 附件下载

使用普通链接指向 PDF、Office 文档、压缩包、CSV、TXT、JSON 或 XML 等文件时，服务端会返回 `Content-Disposition: attachment`，并保留 UTF-8 文件名。

````markdown
[下载示例附件](../assets/sample.txt)
````

预览：[下载示例附件](../assets/sample.txt)

支持的附件扩展名包括 `.pdf`、`.doc`、`.docx`、`.xls`、`.xlsx`、`.ppt`、`.pptx`、`.zip`、`.tar`、`.gz`、`.7z`、`.rar`、`.epub`、`.csv`、`.txt`、`.json`、`.xml`、`.log` 等。附件接口不会暴露 Markdown、隐藏文件、配置文件、符号链接和越界路径。

## 原生 HTML 与兼容性

DocsKit 会转换常见文档平台的 Markdown 写法：

| 写法 | 处理方式 |
| --- | --- |
| HTML 实体 `&nbsp;`、`&copy;` | 解码为对应字符 |
| Emoji 短码 `:smile:` | 转换为 Emoji |
| `::: tip`、`::: warning`、`!!! note` | 转换为提示框 |
| `::: details`、`<details>` | 转换为可折叠详情块 |
| `<Tabs>`、`::: tabs` | 代码标签页转换为多语言代码组，普通标签页转换为详情块 |
| `{#custom-id}` 标题属性 | 保留自定义锚点 |
| `.html` 页面链接 | 指向同名 Markdown 文档 |
| 安全 HTML 标签 | 白名单清洗后渲染 |
| MDX/JSX、未知组件和未知容器 | 显示带提示的源码块 |

安全 HTML 支持 `kbd`、`mark`、`details`、`img`、`table`、`br` 等常见标签；脚本、iframe、事件属性和不安全 URL 会被移除。HTML 中的相对链接和图片会按当前文档路径解析。无法自动转换的内容不会执行，也不会静默丢失，`npm run check` 会列出对应文件和行号。

````markdown
<kbd>Ctrl</kbd> + <mark>高亮</mark>

<details>
<summary>更多说明</summary>

详情块中的 **Markdown** 会正常渲染。
</details>

::: tip
提示框也可以使用平台容器写法。
:::
````

预览：

<kbd>Ctrl</kbd> + <mark>高亮</mark>

<details>
<summary>更多说明</summary>

详情块中的 **Markdown** 会正常渲染。
</details>

::: tip
提示框也可以使用平台容器写法。
:::

## 配置站点

需要调整全局品牌、SEO、页脚、顶部导航、排序、图标或展开方式时，编辑文档目录下的 `docs.config.json`，不要把这些字段写进单篇文档的 front matter。完整字段见[配置文件](../api/configuration.md)。

## 交付前检查

在项目根目录执行 `npm run check`，检查配置、front matter、文档链接、标题锚点、本地资源和 OpenAPI 合同。错误会阻止检查通过；未知字段会产生警告。该检查不会请求外部链接。

- [ ] 文件扩展名为 `.md` 或 `.markdown`。
- [ ] front matter 位于第一行，只使用受支持字段。
- [ ] 每篇文档有清晰的标题和摘要。
- [ ] 相对链接都指向实际存在的文档。
- [ ] 外部链接使用真实的 `https://` 地址。
- [ ] 代码围栏闭合，表格分隔线和列数正确。
- [ ] 公式、Mermaid、代码组和附件在页面中实际渲染正常。
- [ ] 标题锚点和引用式链接定义没有失效。
- [ ] `npm run check` 输出中的兼容回退提示均已确认，必要内容已改写为 DocsKit 原生语法。
