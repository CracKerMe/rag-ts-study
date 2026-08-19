// 单测：Toolbar 分组下拉（client/ui/dropdown.ts）
// 用 jsdom 模拟最小 DOM，覆盖：开关 / 互斥 / 外部点击 / Esc / 键盘导航 /
// 菜单项点击收起 / refreshDropdowns 的 label 同步 / cleanup 解绑
import { JSDOM } from "jsdom";

const dom = new JSDOM(
  '<!DOCTYPE html><html><body><div id="root"></div></body></html>',
  {
    pretendToBeVisual: true,
  },
);
const g: any = globalThis;
g.window = dom.window;
g.document = dom.window.document;
try {
  Object.defineProperty(g, "navigator", {
    value: dom.window.navigator,
    configurable: true,
  });
} catch {
  /* ignore */
}
g.HTMLElement = dom.window.HTMLElement;
g.Node = dom.window.Node;
g.Element = dom.window.Element;
g.SVGElement = (dom.window as any).SVGElement;
g.MutationObserver = dom.window.MutationObserver;
g.getComputedStyle = dom.window.getComputedStyle;
g.DOMRect = dom.window.DOMRect;
g.Range = dom.window.Range;

const { initDropdowns, refreshDropdowns } = await import(
  "../frond-client/src/client/ui/dropdown.js"
);

let failures = 0;
function assert(cond: any, msg: string): void {
  if (!cond) {
    console.error("❌", msg);
    failures++;
  } else {
    console.log("✓", msg);
  }
}
function section(title: string): void {
  console.log(`\n── ${title} ──`);
}

const toolbar = document.createElement("div");
toolbar.id = "toolbar";
// pi-lens-ignore: ast-grep:no-inner-html — test fixture with hardcoded HTML
toolbar.innerHTML = `
  <div class="drop" data-drop="style">
    <button type="button" class="drop-trigger" data-drop-trigger aria-haspopup="menu" aria-expanded="false" aria-controls="drop-style">
      <span class="drop-label" data-drop-label>正文</span>
      <svg class="drop-chev" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <div class="drop-menu" id="drop-style" role="menu" aria-label="段落样式" hidden>
      <button type="button" class="drop-item" data-cmd="paragraph" role="menuitem"><span class="drop-ic">¶</span>正文</button>
      <button type="button" class="drop-item" data-cmd="h1" role="menuitem"><span class="drop-ic h">H1</span>标题 1</button>
      <button type="button" class="drop-item" data-cmd="h2" role="menuitem"><span class="drop-ic h">H2</span>标题 2</button>
    </div>
  </div>
  <div class="drop" data-drop="align">
    <button type="button" class="drop-trigger" data-drop-trigger aria-haspopup="menu" aria-expanded="false" aria-controls="drop-align">
      <span class="drop-label" data-drop-label><span class="drop-ic"><svg viewBox="0 0 24 24"><path d="M21 6H3"/></svg></span></span>
      <svg class="drop-chev" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <div class="drop-menu" id="drop-align" role="menu" aria-label="对齐方式" hidden>
      <button type="button" class="drop-item" data-cmd="alignLeft" role="menuitem"><span class="drop-ic"><svg viewBox="0 0 24 24"><path d="M21 6H3"/></svg></span>左对齐</button>
      <button type="button" class="drop-item" data-cmd="alignCenter" role="menuitem"><span class="drop-ic"><svg viewBox="0 0 24 24"><path d="M21 6H3"/></svg></span>居中</button>
    </div>
  </div>
`;
document.body.appendChild(toolbar);
const outside = document.createElement("button");
outside.id = "outside";
document.body.appendChild(outside);

const styleDrop = toolbar.querySelector<HTMLElement>('[data-drop="style"]')!;
const styleTrig = styleDrop.querySelector<HTMLButtonElement>(
  "[data-drop-trigger]",
)!;
const styleMenu = styleDrop.querySelector<HTMLElement>(".drop-menu")!;
const styleLabel = styleDrop.querySelector<HTMLElement>("[data-drop-label]")!;
const alignDrop = toolbar.querySelector<HTMLElement>('[data-drop="align"]')!;
const alignTrig = alignDrop.querySelector<HTMLButtonElement>(
  "[data-drop-trigger]",
)!;
const alignMenu = alignDrop.querySelector<HTMLElement>(".drop-menu")!;
const items = [
  ...styleMenu.querySelectorAll<HTMLButtonElement>("button[data-cmd]"),
];

const key = (target: HTMLElement, k: string): void => {
  target.dispatchEvent(
    new dom.window.KeyboardEvent("keydown", {
      key: k,
      bubbles: true,
      cancelable: true,
    }),
  );
};

const cleanup = initDropdowns(toolbar);

// ============ 1. 初始状态 ============
section("初始状态");
assert(styleMenu.hidden === true, "菜单默认收起");
assert(
  styleTrig.getAttribute("aria-expanded") === "false",
  "aria-expanded=false",
);
assert(styleLabel.textContent === "正文", "label 显示初始值「正文」");
assert(!styleTrig.classList.contains("active"), "触发器初始不高亮");

// ============ 2. 点击开关 ============
section("点击开关");
styleTrig.click();
assert(styleMenu.hidden === false, "点击触发器打开菜单");
assert(
  styleTrig.getAttribute("aria-expanded") === "true",
  "aria-expanded=true",
);
styleTrig.click();
assert(styleMenu.hidden === true, "再次点击收起");
assert(
  styleTrig.getAttribute("aria-expanded") === "false",
  "aria-expanded=false",
);

// ============ 3. 互斥 ============
section("互斥");
styleTrig.click();
alignTrig.click();
assert(styleMenu.hidden === true, "打开 B 时 A 收起");
assert(alignMenu.hidden === false, "B 打开");

// ============ 4. 外部点击收起 ============
section("外部点击收起");
outside.dispatchEvent(
  new dom.window.MouseEvent("mousedown", { bubbles: true }),
);
assert(alignMenu.hidden === true, "点击下拉外部收起");

// ============ 5. 菜单项点击后收起 ============
section("菜单项点击");
styleTrig.click();
items[1].click();
assert(styleMenu.hidden === true, "选中菜单项后收起");

// ============ 6. 键盘导航 ============
section("键盘导航");
styleTrig.focus();
key(styleTrig, "ArrowDown");
assert(styleMenu.hidden === false, "ArrowDown 打开菜单");
assert(document.activeElement === items[0], "焦点落到第一项");

key(document.activeElement as HTMLElement, "ArrowDown");
assert(document.activeElement === items[1], "ArrowDown 移到第 2 项");
key(document.activeElement as HTMLElement, "ArrowDown");
assert(document.activeElement === items[2], "ArrowDown 移到第 3 项");
key(document.activeElement as HTMLElement, "ArrowDown");
assert(document.activeElement === items[0], "ArrowDown 循环回第 1 项");
key(document.activeElement as HTMLElement, "ArrowUp");
assert(
  document.activeElement === items[items.length - 1],
  "ArrowUp 循环到最后一项",
);
key(document.activeElement as HTMLElement, "Home");
assert(document.activeElement === items[0], "Home 到第一项");
key(document.activeElement as HTMLElement, "End");
assert(document.activeElement === items[items.length - 1], "End 到最后一项");

key(document.activeElement as HTMLElement, "Escape");
assert(styleMenu.hidden === true, "Esc 关闭菜单");
assert(document.activeElement === styleTrig, "Esc 后焦点回到触发器");

// ============ 7. refreshDropdowns label 同步 ============
section("refreshDropdowns 状态同步");
items[1].classList.add("active"); // 模拟 bindToolbar 刷出的 .active（光标在 H1 上）
refreshDropdowns(toolbar);
assert(
  styleLabel.querySelector(".drop-ic")?.textContent === "H1",
  "命中 h1 时 label 换成 H1 图标",
);
assert(styleTrig.classList.contains("active"), "命中时触发器高亮");

items[1].classList.remove("active");
refreshDropdowns(toolbar);
assert(styleLabel.textContent === "正文", "未命中时恢复初始 label");
assert(!styleTrig.classList.contains("active"), "未命中时去掉高亮");
// label 恢复后不应残留克隆的图标
assert(styleLabel.querySelector(".drop-ic") === null, "恢复后无残留图标");

// ============ 8. cleanup ============
section("cleanup 解绑");
cleanup();
styleTrig.click();
assert(styleMenu.hidden === true, "cleanup 后点击不再打开");
outside.dispatchEvent(
  new dom.window.MouseEvent("mousedown", { bubbles: true }),
);

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log("\n所有断言通过 ✓");
