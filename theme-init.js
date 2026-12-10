/* 首屏主题初始化：在页面内容渲染前应用深浅色偏好，避免深色用户看到浅色背景闪烁。
   存储键与 script.js 中的 THEME_STORAGE_KEY 保持一致；本脚本必须先于页面内容执行。
   跟随系统模式下不写入存储，保持 script.js 的系统主题监听能力。 */
(function () {
  "use strict";
  var THEME_STORAGE_KEY = "docs-theme";
  var saved = "";
  try { saved = window.localStorage.getItem(THEME_STORAGE_KEY) || ""; } catch (error) { /* 隐私模式回退到系统偏好 */ }
  var dark;
  if (saved === "dark" || saved === "light") {
    dark = saved === "dark";
  } else {
    try { dark = Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches); } catch (error) { dark = false; }
  }
  document.body.dataset.theme = dark ? "dark" : "light";
})();
