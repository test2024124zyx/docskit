---
title: 页面操作
description: 了解 DocsKit 页面中的导航、搜索和主题操作。
order: 1
icon: mouse-pointer-2
---

# 页面操作

DocsKit 的页面操作集中在顶部栏、侧边栏和文档内容区域。按钮文案和无障碍标签会直接说明动作，避免让读者猜测用途。

## 顶部栏

- 搜索按钮打开全文搜索框。
- 主题按钮在浅色和深色主题之间切换。
- 设置按钮打开字号、代码换行、主题和版本检查；版本号显示在设置面板中。
- LLM 工具按钮提供 `llms.txt`、`llms-full.txt` 和写作 Skill 的安装、下载入口。
- 自定义链接可以跳转到站内文档或外部页面。

顶部栏的显示内容由 `docs.config.json` 中的 `topbar` 配置控制。

## 侧边栏

- 点击目录分组标题可以展开或收起子项。
- `expandMode: "all"` 默认展开全部目录，`expandMode: "accordion"` 让同级目录互斥展开。
- 移动端使用顶部的菜单按钮打开侧边栏，点击遮罩层可以关闭。

搜索操作的详细说明见[全文搜索](../api/search.md)，侧边栏的完整配置见[配置文件](../api/configuration.md)。
