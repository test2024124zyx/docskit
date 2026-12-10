/* API 请求示例复用文档代码块的结构、行号与复制按钮，只保留语言标签和按需高亮。 */
(function (root, factory) {
  const commonjs = typeof module === "object" && module.exports;
  const core = commonjs ? require("./code-block-core") : root.DocsKitCodeBlockCore;
  const view = factory(core);
  if (commonjs) module.exports = view;
  else root.DocsKitApiView = view;
})(typeof window === "undefined" ? globalThis : window, function (codeBlock) {
  "use strict";

  function plugin(system, options = {}) {
    const React = system.React;
    const element = React.createElement;
    const runtime = typeof window === "undefined" ? globalThis : window;

    // 代码块结构与文档正文完全一致；高亮使用文档站已加载的 highlight.js。
    function CodeSample({ code, language, label }) {
      const render = React.useCallback((highlightedHtml) => codeBlock.renderCodeBlock({
        code,
        language,
        label,
        highlightedHtml,
        options: { lineNumbers: true, copy: true }
      }), [code, language, label]);
      const [html, setHtml] = React.useState(() => render(undefined));
      React.useEffect(() => {
        let cancelled = false;
        setHtml(render(undefined));
        const loader = runtime.DocsKitCodeBlock?.load;
        if (!loader) return undefined;
        loader().then((hljs) => {
          if (cancelled || !hljs?.getLanguage) return;
          let highlighted;
          try {
            if (hljs.getLanguage(language)) highlighted = hljs.highlight(code, { language, ignoreIllegals: true }).value;
          } catch { /* 高亮失败时保留纯文本代码块。 */ }
          if (highlighted !== undefined) setHtml(render(highlighted));
        }).catch(() => { /* 高亮库不可用时保留纯文本代码块。 */ });
        return () => { cancelled = true; };
      }, [code, language, label]);
      return element("div", { className: "docskit-api-code", dangerouslySetInnerHTML: { __html: html } });
    }

    function RequestSnippets({ request, requestSnippetsSelectors }) {
      const generators = requestSnippetsSelectors.getSnippetGenerators();
      const entries = Array.from(generators.entries());
      const [selected, setSelected] = React.useState(entries[0]?.[0]);
      const [, refresh] = React.useReducer((value) => value + 1, 0);
      // 自定义请求头变化时重新生成示例，保证复制的代码与真实请求一致。
      React.useEffect(() => (options.subscribe ? options.subscribe(refresh) : undefined), []);
      const effectiveRequest = options.prepareRequest ? options.prepareRequest(request) : request;
      const id = React.useId();
      const active = generators.has(selected) ? selected : entries[0]?.[0];
      const generator = generators.get(active);
      const code = generator ? generator.get("fn")(effectiveRequest) : "";
      const label = generator ? generator.get("title") : "";
      const language = generator ? generator.get("syntax") || "text" : "text";
      if (!entries.length) return null;
      const panelId = `${id}-panel`;
      const tabId = (key) => `${id}-tab-${key}`;

      function revealTab(tab) {
        const list = tab.parentElement;
        const bounds = tab.getBoundingClientRect();
        const left = list.getBoundingClientRect().left + list.clientLeft;
        const right = left + list.clientWidth;
        // 只移动语言条；滚动整页会让用户失去当前代码的位置。
        if (bounds.left < left) list.scrollLeft -= left - bounds.left;
        else if (bounds.right > right) list.scrollLeft += bounds.right - right;
      }

      function navigate(event, current) {
        let next;
        if (event.key === "ArrowRight") next = (current + 1) % entries.length;
        else if (event.key === "ArrowLeft") next = (current + entries.length - 1) % entries.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = entries.length - 1;
        else return;
        event.preventDefault();
        setSelected(entries[next][0]);
        const tab = event.currentTarget.parentElement.querySelectorAll('[role="tab"]')[next];
        tab.focus({ preventScroll: true });
        revealTab(tab);
      }

      return element("div", { className: "request-snippets" },
        // 语言切换直接以主流下划线 tab 呈现，代码默认可见，不再包一层折叠入口。
        element("div", { role: "tablist", "aria-label": "请求示例语言", className: "docskit-api-language-tabs" },
          entries.map(([key, value], index) => element("button", {
            type: "button", role: "tab", id: tabId(key), key, className: `btn${active === key ? " active" : ""}`,
            "aria-controls": panelId, "aria-selected": active === key, tabIndex: active === key ? 0 : -1,
            onClick: (event) => { setSelected(key); revealTab(event.currentTarget); }, onKeyDown: (event) => navigate(event, index)
          }, value.get("title")))
        ),
        element("div", { role: "tabpanel", id: panelId, "aria-labelledby": tabId(active), tabIndex: 0 },
          element(CodeSample, { code, language, label })
        )
      );
    }

    return { components: { RequestSnippets } };
  }

  return { plugin };
});
