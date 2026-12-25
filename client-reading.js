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
  let settings = { version: "", repository: null };
  let checkingVersion = false;
  let initialized = false;
  let currentFontSize = DEFAULT_FONT_SIZE;
  let currentCodeWrap = false;
  let persistenceFailed = false;

  function readStoredFontSize() {
    try {
      const value = Number(root.localStorage.getItem(FONT_SIZE_KEY));
      return Number.isInteger(value) ? clampFont(value) : DEFAULT_FONT_SIZE;
    } catch { return DEFAULT_FONT_SIZE; }
  }

  function readStoredCodeWrap() {
    try { return root.localStorage.getItem(CODE_WRAP_KEY) === "true"; } catch { return false; }
  }

  function ensureInitialized() {
    if (initialized) return;
    currentFontSize = readStoredFontSize();
    currentCodeWrap = readStoredCodeWrap();
    initialized = true;
  }

  function readFontSize() {
    ensureInitialized();
    return currentFontSize;
  }

  function readCodeWrap() {
    ensureInitialized();
    return currentCodeWrap;
  }

  function writePreference(key, value) {
    try {
      root.localStorage.setItem(key, String(value));
      persistenceFailed = false;
      return true;
    } catch {
      // 存储不可用时保留当前会话内存状态，并通过面板提示用户。
      persistenceFailed = true;
      return false;
    }
  }

  function clampFont(value) {
    return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(Number(value) || DEFAULT_FONT_SIZE)));
  }

  function configure(options) {
    if (!options || typeof options !== "object") return;
    const repository = options.repository;
    const validRepository = repository
      && typeof repository.owner === "string"
      && typeof repository.repo === "string"
      && /^[A-Za-z0-9_.-]+$/.test(repository.owner)
      && /^[A-Za-z0-9_.-]+$/.test(repository.repo)
      ? { owner: repository.owner, repo: repository.repo }
      : null;
    settings = {
      version: typeof options.version === "string" ? options.version.trim() : "",
      repository: validRepository
    };
  }

  function parseVersion(value) {
    const raw = String(value || "").trim();
    const match = raw.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i);
    if (!match) return null;
    return {
      raw,
      major: Number(match[1]),
      minor: Number(match[2]),
      patch: Number(match[3]),
      prerelease: match[4] || ""
    };
  }

  function comparePrerelease(left, right) {
    if (!left && !right) return 0;
    if (!left) return 1;
    if (!right) return -1;
    const leftParts = left.split(".");
    const rightParts = right.split(".");
    for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
      if (leftParts[index] === undefined) return -1;
      if (rightParts[index] === undefined) return 1;
      const leftNumeric = /^\d+$/.test(leftParts[index]);
      const rightNumeric = /^\d+$/.test(rightParts[index]);
      if (leftNumeric && rightNumeric) {
        const leftNumber = Number(leftParts[index]);
        const rightNumber = Number(rightParts[index]);
        if (leftNumber !== rightNumber) return leftNumber < rightNumber ? -1 : 1;
      } else if (leftNumeric) return -1;
      else if (rightNumeric) return 1;
      else if (leftParts[index] !== rightParts[index]) return leftParts[index] < rightParts[index] ? -1 : 1;
    }
    return 0;
  }

  function compareVersions(left, right) {
    if (!left || !right) return 0;
    if (left.major !== right.major) return left.major < right.major ? -1 : 1;
    if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
    if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
    return comparePrerelease(left.prerelease, right.prerelease);
  }

  function highestVersion(names) {
    let best = null;
    for (const name of names || []) {
      const parsed = parseVersion(name);
      if (!parsed) continue;
      if (!best || compareVersions(parsed, best.parsed) > 0) best = { raw: parsed.raw, parsed };
    }
    return best;
  }

  async function checkLatestVersion({ button, status, link }) {
    if (checkingVersion || !settings.repository) return;
    checkingVersion = true;
    const label = button.textContent;
    button.disabled = true;
    button.textContent = "检查中…";
    button.setAttribute("aria-busy", "true");
    status.className = "reading-panel__version-status";
    status.textContent = "正在检查 GitHub 上的最新版本…";
    link.hidden = true;
    try {
      if (typeof root.fetch !== "function") throw new Error("fetch 不可用");
      const { owner, repo } = settings.repository;
      const response = await root.fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tags?per_page=100`, {
        headers: { Accept: "application/vnd.github+json" },
        cache: "no-store"
      });
      if (response.status === 403 || response.status === 429) {
        status.className = "reading-panel__version-status is-error";
        status.textContent = "GitHub 请求过于频繁，请稍后再试。";
        return;
      }
      if (response.status === 404) {
        status.className = "reading-panel__version-status is-error";
        status.textContent = "GitHub 仓库或版本标签不存在。";
        return;
      }
      if (!response.ok) {
        status.className = "reading-panel__version-status is-error";
        status.textContent = `检查失败（GitHub 返回 HTTP ${response.status}）。`;
        return;
      }
      const payload = await response.json();
      const latest = highestVersion(Array.isArray(payload) ? payload.map((tag) => tag && tag.name) : []);
      if (!latest) {
        status.className = "reading-panel__version-status is-error";
        status.textContent = "GitHub 上没有可识别的版本标签。";
        return;
      }
      link.href = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tags`;
      link.hidden = false;
      const current = parseVersion(settings.version);
      if (!current) {
        status.className = "reading-panel__version-status is-update";
        status.textContent = `GitHub 最新标签：${latest.raw}。`;
        return;
      }
      const comparison = compareVersions(latest.parsed, current);
      if (comparison > 0) {
        status.className = "reading-panel__version-status is-update";
        status.textContent = `发现新版本 ${latest.raw}（当前 ${current.raw}）。`;
      } else if (comparison === 0) {
        status.className = "reading-panel__version-status is-success";
        status.textContent = "已是最新版本。";
      } else {
        status.className = "reading-panel__version-status";
        status.textContent = `当前版本 ${current.raw} 高于 GitHub 最新标签 ${latest.raw}。`;
      }
    } catch {
      status.className = "reading-panel__version-status is-error";
      status.textContent = "检查失败：无法访问 GitHub，请检查网络或站点的 connect-src 配置。";
    } finally {
      checkingVersion = false;
      button.disabled = false;
      button.textContent = label;
      button.removeAttribute("aria-busy");
    }
  }

  function applyPreferences() {
    ensureInitialized();
    root.document.documentElement.style.setProperty("--reading-font-size", `${currentFontSize}px`);
    root.document.body.classList.toggle("code-wrap", currentCodeWrap);
    return { fontSize: currentFontSize, codeWrap: currentCodeWrap, persisted: !persistenceFailed };
  }

  function setFontSize(value) {
    ensureInitialized();
    currentFontSize = clampFont(value);
    writePreference(FONT_SIZE_KEY, currentFontSize);
    applyPreferences();
    syncPanel();
    return currentFontSize;
  }

  function setCodeWrap(value) {
    ensureInitialized();
    currentCodeWrap = value === true;
    writePreference(CODE_WRAP_KEY, currentCodeWrap);
    applyPreferences();
    syncPanel();
    return currentCodeWrap;
  }

  function themeMode() {
    return root.DocsKitTheme?.mode?.() || "light";
  }

  function syncPanel() {
    if (!panel) return;
    ensureInitialized();
    const mode = themeMode();
    panel.querySelectorAll("[data-theme-mode]").forEach((button) => {
      const active = button.dataset.themeMode === mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    const value = panel.querySelector(".reading-panel__font-value");
    if (value) value.textContent = String(currentFontSize);
    const wrap = panel.querySelector('.reading-panel__toggle input');
    if (wrap) wrap.checked = currentCodeWrap;
    const minus = panel.querySelector('[data-font-step="-1"]');
    const plus = panel.querySelector('[data-font-step="1"]');
    if (minus) minus.disabled = currentFontSize <= MIN_FONT_SIZE;
    if (plus) plus.disabled = currentFontSize >= MAX_FONT_SIZE;
    const notice = panel.querySelector(".reading-panel__notice");
    if (notice) notice.hidden = !persistenceFailed;
    const versionCurrent = panel.querySelector(".reading-panel__version-current");
    if (versionCurrent) versionCurrent.textContent = settings.version || "未设置";
    const versionCheck = panel.querySelector(".reading-panel__version-check");
    if (versionCheck && !checkingVersion) {
      versionCheck.disabled = !settings.repository;
      if (!settings.repository) versionCheck.title = "未配置 GitHub 仓库地址";
      else versionCheck.removeAttribute("title");
    }
  }

  function releaseDismissListeners() {
    if (outsideHandler) { root.document.removeEventListener("click", outsideHandler); outsideHandler = null; }
    if (escapeHandler) { root.document.removeEventListener("keydown", escapeHandler); escapeHandler = null; }
  }

  function closePanel() {
    if (!panel) return;
    panel.hidden = true;
    releaseDismissListeners();
    panelTrigger?.focus?.({ preventScroll: true });
    panelTrigger = null;
  }

  function buildPanel() {
    if (panel && panel.isConnected) return panel;
    const element = (tag) => root.document.createElement(tag);
    panel = element("div");
    panel.className = "reading-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "设置");
    panel.hidden = true;

    const header = element("div");
    header.className = "reading-panel__header";
    const title = element("strong");
    title.textContent = "设置";
    const close = element("button");
    close.type = "button";
    close.className = "reading-panel__close";
    close.setAttribute("aria-label", "关闭设置");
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

    const versionSection = element("div");
    versionSection.className = "reading-panel__section reading-panel__version";
    const versionLabel = element("span");
    versionLabel.className = "reading-panel__label";
    versionLabel.textContent = "版本";
    const versionRow = element("div");
    versionRow.className = "reading-panel__version-row";
    const versionCurrent = element("code");
    versionCurrent.className = "reading-panel__version-current";
    versionCurrent.textContent = settings.version || "未设置";
    const versionCheck = element("button");
    versionCheck.type = "button";
    versionCheck.className = "reading-panel__version-check";
    versionCheck.textContent = "检查更新";
    versionCheck.setAttribute("aria-label", "从 GitHub 检查新版本");
    versionCheck.disabled = !settings.repository;
    if (!settings.repository) versionCheck.title = "未配置 GitHub 仓库地址";
    const versionStatus = element("p");
    versionStatus.className = "reading-panel__version-status";
    versionStatus.setAttribute("role", "status");
    versionStatus.setAttribute("aria-live", "polite");
    versionStatus.textContent = !settings.repository
      ? "未配置 GitHub 仓库，无法检查更新。"
      : (settings.version ? `当前版本 ${settings.version}` : "未设置版本号。");
    const versionLink = element("a");
    versionLink.className = "reading-panel__version-link";
    versionLink.hidden = true;
    versionLink.target = "_blank";
    versionLink.rel = "noreferrer";
    versionLink.textContent = "查看 GitHub 版本标签";
    versionCheck.addEventListener("click", () => { void checkLatestVersion({ button: versionCheck, status: versionStatus, link: versionLink }); });
    versionRow.append(versionCurrent, versionCheck);
    versionSection.append(versionLabel, versionRow, versionStatus, versionLink);

    const storageNotice = element("p");
    storageNotice.className = "reading-panel__notice";
    storageNotice.setAttribute("role", "status");
    storageNotice.setAttribute("aria-live", "polite");
    storageNotice.hidden = true;
    storageNotice.textContent = "浏览器存储不可用，阅读设置仅在当前页面有效。";

    panel.append(header, storageNotice, themeSection, fontSection, wrapSection, versionSection);
    root.document.body.append(panel);
    return panel;
  }

  function openPanel(trigger) {
    buildPanel();
    // 复用单例对话框并替换旧关闭监听，避免连续打开产生多个面板或监听泄漏。
    releaseDismissListeners();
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

  function renderTopbar(container, options) {
    if (!container) return;
    configure(options);
    const button = root.document.createElement("button");
    button.type = "button";
    button.className = "reading-settings-button icon-button";
    button.dataset.action = "open-reading-settings";
    button.setAttribute("aria-label", "设置");
    button.title = "阅读与版本设置";
    button.innerHTML = (root.iconSvg ? root.iconSvg("sliders-horizontal", "reading-settings-icon") : '<span class="reading-settings-icon" aria-hidden="true">≡</span>');
    button.addEventListener("click", () => openPanel(button));
    container.append(button);
  }

  function init(options) {
    configure(options);
    currentFontSize = readStoredFontSize();
    currentCodeWrap = readStoredCodeWrap();
    persistenceFailed = false;
    initialized = true;
    applyPreferences();
  }

  return {
    init,
    applyPreferences,
    renderTopbar,
    getFontSize: readFontSize,
    setFontSize,
    getCodeWrap: readCodeWrap,
    setCodeWrap,
    isPersistenceFailed: () => persistenceFailed,
    parseVersion,
    compareVersions,
    MIN_FONT_SIZE,
    MAX_FONT_SIZE
  };
});
