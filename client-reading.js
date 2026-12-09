/* 阅读偏好：字号、代码跳行与主题跟随系统，保存在 localStorage。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DocsKitReading = api;
})(typeof window === "undefined" ? globalThis : window, function (root) {
  "use strict";
  const FONT_SIZE_KEY = "docs-reading-font-size";
  const CODE_WRAP_KEY = "docs-code-wrap";
  const MIN_FONT_SIZE = 14;
  const MAX_FONT_SIZE = 20;
  const DEFAULT_FONT_SIZE = 16;
  let panel = null;
  let panelTrigger = null;
  let outsideHandler = null;
  let escapeHandler = null;

  function readFontSize() {
    try {
      const value = Number(root.localStorage.getItem(FONT_SIZE_KEY));
      return Number.isInteger(value) ? clampFont(value) : DEFAULT_FONT_SIZE;
    } catch { return DEFAULT_FONT_SIZE; }
  }

  function readCodeWrap() {
    try { return root.localStorage.getItem(CODE_WRAP_KEY) === "true"; } catch { return false; }
  }

  function writePreference(key, value) {
    try { root.localStorage.setItem(key, String(value)); } catch { /* 隐私模式只保留当前页面效果 */ }
  }

  function clampFont(value) {
    return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(Number(value) || DEFAULT_FONT_SIZE)));
  }

  function applyPreferences() {
    const fontSize = readFontSize();
    root.document.documentElement.style.setProperty("--reading-font-size", `${fontSize}px`);
    root.document.body.classList.toggle("code-wrap", readCodeWrap());
    return { fontSize, codeWrap: readCodeWrap() };
  }

  function setFontSize(value) {
    const next = clampFont(value);
    writePreference(FONT_SIZE_KEY, next);
    applyPreferences();
    return next;
  }

  function setCodeWrap(value) {
    writePreference(CODE_WRAP_KEY, value === true);
    applyPreferences();
    return value === true;
  }

  function themeMode() {
    return root.DocsKitTheme?.mode?.() || "light";
  }

  function syncPanel() {
    if (!panel) return;
    const mode = themeMode();
    panel.querySelectorAll("[data-theme-mode]").forEach((button) => {
      const active = button.dataset.themeMode === mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    const value = panel.querySelector(".reading-panel__font-value");
    if (value) value.textContent = String(readFontSize());
    const wrap = panel.querySelector('.reading-panel__toggle input');
    if (wrap) wrap.checked = readCodeWrap();
    const minus = panel.querySelector('[data-font-step="-1"]');
    const plus = panel.querySelector('[data-font-step="1"]');
    if (minus) minus.disabled = readFontSize() <= MIN_FONT_SIZE;
    if (plus) plus.disabled = readFontSize() >= MAX_FONT_SIZE;
  }

  function closePanel() {
    if (!panel) return;
    panel.hidden = true;
    if (outsideHandler) { root.document.removeEventListener("click", outsideHandler); outsideHandler = null; }
    if (escapeHandler) { root.document.removeEventListener("keydown", escapeHandler); escapeHandler = null; }
    panelTrigger?.focus?.({ preventScroll: true });
    panelTrigger = null;
  }

  function buildPanel() {
    const element = (tag) => root.document.createElement(tag);
    panel = element("div");
    panel.className = "reading-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "阅读设置");
    panel.hidden = true;

    const header = element("div");
    header.className = "reading-panel__header";
    const title = element("strong");
    title.textContent = "阅读设置";
    const close = element("button");
    close.type = "button";
    close.className = "reading-panel__close";
    close.setAttribute("aria-label", "关闭阅读设置");
    close.textContent = "×";
    close.addEventListener("click", closePanel);
    header.append(title, close);

    const themeSection = element("div");
    themeSection.className = "reading-panel__section";
    const themeLabel = element("span");
    themeLabel.className = "reading-panel__label";
    themeLabel.textContent = "主题";
    const segmented = element("div");
    segmented.className = "reading-panel__segmented";
    for (const [value, label] of [["light", "浅色"], ["dark", "深色"], ["system", "跟随系统"]]) {
      const button = element("button");
      button.type = "button";
      button.dataset.themeMode = value;
      button.textContent = label;
      button.addEventListener("click", () => {
        if (value === "system") root.DocsKitTheme?.followSystem?.();
        else root.DocsKitTheme?.set?.(value);
        syncPanel();
      });
      segmented.append(button);
    }
    themeSection.append(themeLabel, segmented);

    const fontSection = element("div");
    fontSection.className = "reading-panel__section";
    const fontLabel = element("span");
    fontLabel.className = "reading-panel__label";
    fontLabel.textContent = "正文字号";
    const fontControls = element("div");
    fontControls.className = "reading-panel__font";
    const minus = element("button");
    minus.type = "button";
    minus.dataset.fontStep = "-1";
    minus.setAttribute("aria-label", "减小字号");
    minus.textContent = "A−";
    const value = element("span");
    value.className = "reading-panel__font-value";
    const plus = element("button");
    plus.type = "button";
    plus.dataset.fontStep = "1";
    plus.setAttribute("aria-label", "增大字号");
    plus.textContent = "A+";
    minus.addEventListener("click", () => { setFontSize(readFontSize() - 1); syncPanel(); });
    plus.addEventListener("click", () => { setFontSize(readFontSize() + 1); syncPanel(); });
    fontControls.append(minus, value, plus);
    fontSection.append(fontLabel, fontControls);

    const wrapSection = element("label");
    wrapSection.className = "reading-panel__section reading-panel__toggle";
    const wrapLabel = element("span");
    wrapLabel.textContent = "代码自动换行";
    const wrapInput = element("input");
    wrapInput.type = "checkbox";
    wrapInput.addEventListener("change", () => { setCodeWrap(wrapInput.checked); });
    wrapSection.append(wrapLabel, wrapInput);

    panel.append(header, themeSection, fontSection, wrapSection);
    root.document.body.append(panel);
    return panel;
  }

  function openPanel(trigger) {
    buildPanel();
    panelTrigger = trigger || null;
    syncPanel();
    panel.hidden = false;
    outsideHandler = (event) => {
      if (panel.contains(event.target) || trigger?.contains?.(event.target)) return;
      closePanel();
    };
    escapeHandler = (event) => { if (event.key === "Escape") closePanel(); };
    root.document.addEventListener("click", outsideHandler);
    root.document.addEventListener("keydown", escapeHandler);
    panel.querySelector("[data-theme-mode]")?.focus?.({ preventScroll: true });
  }

  function renderTopbar(container) {
    if (!container) return;
    const button = root.document.createElement("button");
    button.type = "button";
    button.className = "reading-settings-button icon-button";
    button.dataset.action = "open-reading-settings";
    button.setAttribute("aria-label", "阅读设置");
    button.title = "阅读设置";
    button.innerHTML = (root.iconSvg ? root.iconSvg("sliders-horizontal", "reading-settings-icon") : '<span class="reading-settings-icon" aria-hidden="true">≡</span>');
    button.addEventListener("click", () => openPanel(button));
    container.append(button);
  }

  function init() {
    applyPreferences();
  }

  return { init, applyPreferences, renderTopbar, getFontSize: readFontSize, setFontSize, getCodeWrap: readCodeWrap, setCodeWrap, MIN_FONT_SIZE, MAX_FONT_SIZE };
});
