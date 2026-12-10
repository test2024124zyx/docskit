/* 顶栏 LLM 工具菜单：聚合 llms 索引、全文和写作 Skill 的公开入口。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitLlmTools = api;
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";

  const DEFAULT_URLS = {
    llmsUrl: "/llms.txt",
    llmsFullUrl: "/llms-full.txt",
    skillInstallUrl: "/skills/install.md",
    skillArchiveUrl: "/docskit-doc-writing.zip"
  };
  let panel = null;
  let trigger = null;
  let outsideHandler = null;
  let keyHandler = null;
  let sequence = 0;

  function icon(name) {
    return root.iconSvg ? root.iconSvg(name, "llm-tools-icon") : '<span class="llm-tools-icon-fallback" aria-hidden="true">✦</span>';
  }

  function safeHref(value, fallback) {
    const raw = typeof value === "string" && value ? value : fallback;
    try {
      const url = new URL(raw, root.location.href);
      return /^https?:$/.test(url.protocol) ? raw : fallback;
    } catch { return fallback; }
  }

  function buildItem(options) {
    const link = root.document.createElement("a");
    link.className = "llm-tools-item";
    link.setAttribute("role", "menuitem");
    link.tabIndex = -1;
    link.href = options.href;
    if (options.download) link.setAttribute("download", "");
    else {
      link.target = "_blank";
      link.rel = "noreferrer";
    }
    const glyph = root.document.createElement("span");
    glyph.className = "llm-tools-item__icon";
    glyph.innerHTML = icon(options.icon);
    const text = root.document.createElement("span");
    text.className = "llm-tools-item__text";
    const title = root.document.createElement("strong");
    title.textContent = options.title;
    const description = root.document.createElement("small");
    description.textContent = options.description;
    text.append(title, description);
    link.append(glyph, text);
    return link;
  }

  function close(restoreFocus = false) {
    if (!panel || !trigger) return;
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (outsideHandler) {
      root.document.removeEventListener("click", outsideHandler);
      outsideHandler = null;
    }
    if (keyHandler) {
      root.document.removeEventListener("keydown", keyHandler);
      keyHandler = null;
    }
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function menuItems() {
    return panel ? Array.from(panel.querySelectorAll('[role="menuitem"]')) : [];
  }

  function focusItem(index) {
    const items = menuItems();
    if (!items.length) return;
    const next = (index + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  }

  function open() {
    if (!panel || !trigger) return;
    panel.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    outsideHandler = (event) => {
      if (panel.contains(event.target) || trigger.contains(event.target)) return;
      close(false);
    };
    keyHandler = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
        return;
      }
      if (event.key === "Tab") {
        close(false);
        return;
      }
      const items = menuItems();
      if (!items.length) return;
      const current = items.indexOf(root.document.activeElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusItem(current < 0 ? 0 : current + 1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        focusItem(current < 0 ? items.length - 1 : current - 1);
      } else if (event.key === "Home") {
        event.preventDefault();
        focusItem(0);
      } else if (event.key === "End") {
        event.preventDefault();
        focusItem(items.length - 1);
      }
    };
    root.document.addEventListener("click", outsideHandler);
    root.document.addEventListener("keydown", keyHandler);
    focusItem(0);
  }

  function buildPanel(urls) {
    const element = root.document.createElement("div");
    element.className = "llm-tools-panel";
    element.id = `llm-tools-menu-${++sequence}`;
    element.setAttribute("role", "menu");
    element.setAttribute("aria-label", "LLM 工具");
    element.hidden = true;

    const heading = root.document.createElement("p");
    heading.className = "llm-tools-panel__heading";
    heading.setAttribute("role", "presentation");
    heading.textContent = "LLM 工具";

    const contextGroup = root.document.createElement("div");
    contextGroup.className = "llm-tools-group";
    contextGroup.setAttribute("role", "group");
    contextGroup.setAttribute("aria-label", "站点上下文");
    const contextLabel = root.document.createElement("span");
    contextLabel.className = "llm-tools-group__label";
    contextLabel.textContent = "站点上下文";
    contextGroup.append(
      contextLabel,
      buildItem({
        icon: "list",
        title: "llms.txt 索引",
        description: "公开文档的 Markdown 入口列表，适合先交给 LLM 建立文档地图。",
        href: urls.llmsUrl
      }),
      buildItem({
        icon: "book-open",
        title: "llms-full.txt 全文",
        description: "全部公开正文的合并 Markdown，适合一次性读取整个站点。",
        href: urls.llmsFullUrl
      })
    );

    const skillGroup = root.document.createElement("div");
    skillGroup.className = "llm-tools-group";
    skillGroup.setAttribute("role", "group");
    skillGroup.setAttribute("aria-label", "写作工具");
    const skillLabel = root.document.createElement("span");
    skillLabel.className = "llm-tools-group__label";
    skillLabel.textContent = "写作工具";
    skillGroup.append(
      skillLabel,
      buildItem({
        icon: "graduation-cap",
        title: "写作 Skill 安装说明",
        description: "将 DocsKit 文档规范接入 Codex 等智能体。",
        href: urls.skillInstallUrl
      }),
      buildItem({
        icon: "download",
        title: "下载写作 Skill",
        description: "docskit-doc-writing.zip，包含 SKILL.md 和参考文件。",
        href: urls.skillArchiveUrl,
        download: true
      })
    );

    element.append(heading, contextGroup, skillGroup);
    element.addEventListener("click", (event) => {
      if (event.target.closest?.('[role="menuitem"]')) close(false);
    });
    return element;
  }

  function teardown() {
    close(false);
    panel?.remove();
    panel = null;
    trigger?.remove();
    trigger = null;
  }

  function renderTopbar(container, options = {}) {
    if (!container) return;
    teardown();
    const urls = {
      llmsUrl: safeHref(options.llmsUrl, DEFAULT_URLS.llmsUrl),
      llmsFullUrl: safeHref(options.llmsFullUrl, DEFAULT_URLS.llmsFullUrl),
      skillInstallUrl: safeHref(options.skillInstallUrl, DEFAULT_URLS.skillInstallUrl),
      skillArchiveUrl: safeHref(options.skillArchiveUrl, DEFAULT_URLS.skillArchiveUrl)
    };
    trigger = root.document.createElement("button");
    trigger.type = "button";
    trigger.className = "llm-tools-button icon-button";
    trigger.dataset.action = "open-llm-tools";
    trigger.setAttribute("aria-label", "LLM 工具");
    trigger.title = "LLM 工具";
    trigger.setAttribute("aria-haspopup", "menu");
    trigger.setAttribute("aria-expanded", "false");
    trigger.innerHTML = root.iconSvg
      ? root.iconSvg("sparkles", "llm-tools-trigger-icon")
      : '<span class="llm-tools-trigger-icon" aria-hidden="true">✦</span>';
    panel = buildPanel(urls);
    trigger.setAttribute("aria-controls", panel.id);
    trigger.addEventListener("click", () => {
      if (panel.hidden) open();
      else close(true);
    });
    container.append(trigger);
    root.document.body.append(panel);
  }

  return { renderTopbar, close };
});
