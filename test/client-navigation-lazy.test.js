"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const createNavigation = require("../client-navigation");

const HTML = `<!doctype html><html><body>
  <div id="sidebar"><div id="sidebar-intro"></div><nav id="sidebar-nav"></nav><div id="sidebar-footer"></div></div>
  <div class="mobile-overlay"></div><details class="mobile-toc"></details><main></main><aside class="toc"></aside>
  <button data-action="toggle-sidebar"></button>
</body></html>`;

function treeFixture() {
  return [{
    type: "directory", path: "guide", title: "指南", icon: "folder", iconColors: [],
    children: [{
      type: "directory", path: "guide/nested", title: "深入", icon: "folder", iconColors: [],
      children: [{ type: "file", path: "guide/nested/deep.md", title: "深入文档", icon: "file-markdown", iconColors: [] }]
    }, { type: "file", path: "guide/intro.md", title: "指南入口", icon: "file-markdown", iconColors: [] }]
  }, {
    type: "directory", path: "components", title: "组件", icon: "folder", iconColors: [],
    children: [{ type: "file", path: "components/button.md", title: "按钮", icon: "file-markdown", iconColors: [] }]
  }];
}

function mount(tree, defaultPath = "guide/intro.md", expandMode = "accordion") {
  const dom = new JSDOM(HTML, { pretendToBeVisual: true });
  const { window } = dom;
  const state = {
    config: { site: { title: "测试文档", eyebrow: "DOCS" }, sidebar: { expandMode, indent: 12 } },
    tree, defaultPath, currentPath: defaultPath
  };
  const navigation = createNavigation({
    state, window, document: window.document,
    docUrl: (value) => `/?doc=${encodeURIComponent(value)}`,
    staticBuildData: () => null, staticUrl: (value) => value,
    iconSvg: (name, className) => `<svg class="${className || ""}" data-icon="${name}"></svg>`,
    copyTextToClipboard: async () => {}, showToast: () => {}
  });
  return { dom, window, document: window.document, navigation };
}

function groupOf(document, pathValue) {
  return Array.from(document.querySelectorAll(".side-nav__group[data-group-path]")).find((group) => group.dataset.groupPath === pathValue) || null;
}

test("手风琴导航只在展开时迭代加载直接子级", () => {
  const mounted = mount(treeFixture());
  try {
    mounted.navigation.renderSidebar();
    const guide = groupOf(mounted.document, "guide");
    const nested = groupOf(mounted.document, "guide/nested");
    assert.ok(guide);
    assert.equal(guide.querySelector(":scope > .side-nav__heading").getAttribute("aria-expanded"), "true");
    assert.ok(nested);
    assert.equal(nested.querySelector(":scope > .side-nav__heading").getAttribute("aria-expanded"), "false");
    assert.equal(mounted.document.querySelector('.side-nav__link[data-doc-path="guide/nested/deep.md"]'), null);

    mounted.navigation.setGroupExpanded(nested, true);
    assert.equal(nested.querySelector(":scope > .side-nav__heading").getAttribute("aria-expanded"), "true");
    assert.ok(mounted.document.querySelector('.side-nav__link[data-doc-path="guide/nested/deep.md"]'));
    // 展开时只加载当前分组的直接子级，未展开的 components 仍保持空容器。
    assert.equal(groupOf(mounted.document, "components").querySelector(":scope > .side-nav__children").children.length, 0);
  } finally {
    mounted.dom.window.close();
  }
});

test("setActiveNav 迭代展开深层路径并激活懒加载链接", () => {
  const mounted = mount(treeFixture());
  try {
    mounted.navigation.renderSidebar();
    assert.equal(mounted.document.querySelector('.side-nav__link[data-doc-path="guide/nested/deep.md"]'), null);
    mounted.navigation.setActiveNav("guide/nested/deep.md");
    const deep = mounted.document.querySelector('.side-nav__link[data-doc-path="guide/nested/deep.md"]');
    assert.ok(deep);
    assert.equal(deep.getAttribute("aria-current"), "page");
    assert.equal(groupOf(mounted.document, "guide/nested").querySelector(":scope > .side-nav__heading").getAttribute("aria-expanded"), "true");
  } finally {
    mounted.dom.window.close();
  }
});

test("全展开模式用迭代队列加载完整导航树", () => {
  const mounted = mount(treeFixture(), "guide/intro.md", "all");
  try {
    mounted.navigation.renderSidebar();
    assert.ok(mounted.document.querySelector('.side-nav__link[data-doc-path="guide/nested/deep.md"]'));
    assert.ok(mounted.document.querySelector('.side-nav__link[data-doc-path="components/button.md"]'));
  } finally {
    mounted.dom.window.close();
  }
});
