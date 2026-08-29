// 单测：字体是否真的落到导出产物里
// 用真实的 Tiptap 编辑器产出正文 HTML（而不是手写字符串），再走 buildExportHtml，
// 断言「工具栏选区字体/字号」与「页面设置的正文、各级标题字体」两条来源在导出里都以
// 可生效的形式存在——这正是「编辑器里看着对、导出后变默认字体」的高发环节。
import { JSDOM } from "jsdom";

const dom = new JSDOM(
  '<!DOCTYPE html><html><body><div id="root"></div></body></html>',
  { pretendToBeVisual: true },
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
g.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as any;
g.cancelAnimationFrame = (id: number) => clearTimeout(id) as any;
g.DOMRect = dom.window.DOMRect;
g.Range = dom.window.Range;
g.getSelection = () => null;

const { Editor } = await import("@tiptap/core");
const { default: StarterKit } = await import("@tiptap/starter-kit");
const { default: TextStyle } = await import("@tiptap/extension-text-style");
const { default: FontFamily } = await import("@tiptap/extension-font-family");
const { FontSize } = await import("../web/src/features/editor/extensions/font-size.js");
const { FONT_CATALOG } = await import("../web/src/features/editor/lib/fonts.js");
const { DEFAULT_PAGE_SETUP } = await import("../web/src/features/editor/lib/page-setup.js");
const { buildExportHtml, collectUsedFonts } = await import("../web/src/features/editor/lib/export-html.js");
type PageSetup = import("../web/src/features/editor/lib/page-setup.js").PageSetup;

let failures = 0;
function assert(cond: unknown, msg: string): void {
  if (cond) return;
  failures++;
  console.error(`✗ ${msg}`);
}
const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 序列化到 style 属性里时，字体栈里的双引号会变成 &quot; */
const asAttr = (stack: string): string => stack.replace(/"/g, "&quot;");

function stackOf(key: string): string {
  const found = FONT_CATALOG.find((f) => f.key === key);
  if (!found) throw new Error(`字体目录里缺少 ${key}`);
  return found.stack;
}

const kaiti = stackOf("kaiti");
const fangsong = stackOf("fangsong-gb");
const heiti = stackOf("heiti");
const times = stackOf("times");

// ---------- 1. 用真实编辑器造正文：整段仿宋（页面设置），局部楷体 + 局部大字号（选区级） ----------
const editor = new Editor({
  element: document.getElementById("root")!,
  extensions: [StarterKit.configure({ heading: { levels: [1, 2, 3] } }), TextStyle, FontFamily, FontSize],
  content: "<h1>公文标题</h1><p>需要强调的一段话，其余保持正文样式。</p>",
});

// 选中正文段落里的「需要强调」四个字，套楷体 + 24pt
let paragraphStart = 0;
editor.state.doc.descendants((node, pos) => {
  if (!paragraphStart && node.type.name === "paragraph") paragraphStart = pos + 1;
});
editor.commands.setTextSelection({ from: paragraphStart, to: paragraphStart + 4 });
editor.commands.setFontFamily(kaiti);
editor.commands.setFontSize("24pt");

const bodyHtml = editor.getHTML();
assert(bodyHtml.includes("font-family"), "编辑器产出的 HTML 应当带上 font-family（选区字体没写进文档就谈不上导出）");
assert(bodyHtml.includes("font-size: 24pt"), "编辑器产出的 HTML 应当带上 font-size");
assert(
  /<span style="[^"]*font-family[^"]*font-size|<span style="[^"]*font-size[^"]*font-family/.test(bodyHtml),
  "字体与字号应当合并在同一个 <span> 上，而不是套两层",
);

// ---------- 2. 页面设置：正文仿宋、H1/H2 黑体、文档默认西文衬线 ----------
const setup: PageSetup = structuredClone(DEFAULT_PAGE_SETUP);
setup.typography.baseFontFamily = times;
setup.typography.body.fontFamily = fangsong;
setup.typography.body.fontSizePt = 16;
setup.typography.headings.h1.fontFamily = heiti;
setup.typography.headings.h1.fontSizePt = 22;
setup.typography.headings.h2.fontFamily = heiti;

const out = buildExportHtml(setup, bodyHtml);

// 选区级：内联 style 原样进入导出。内联样式的优先级高于任何选择器，
// 所以只要它还在，段落级的仿宋就压不住这几个字的楷体。
assert(out.includes(`font-family: ${asAttr(kaiti)}`), "选区楷体应当以内联 style 出现在导出里");
assert(new RegExp(`font-family: ${escapeRe(asAttr(kaiti))}[^>]*>需要强调<`).test(out), "选区字体应当仍然包着原文");
assert(out.includes("font-size: 24pt"), "选区字号应当以内联 style 出现在导出里");

// 页面设置级：编译成作用域限定在导出正文根下的 CSS 规则
assert(
  new RegExp(`\\.ed-doc \\.ed-body p \\{[^}]*font-family: ${escapeRe(fangsong)}`).test(out),
  "正文仿宋应当编译成 .ed-doc .ed-body p 的 font-family 规则",
);
assert(new RegExp(`\\.ed-doc \\.ed-body p \\{[^}]*font-size: 16pt`).test(out), "正文字号应当编译成 pt 值");
assert(new RegExp(`\\.ed-doc \\.ed-body h1 \\{[^}]*font-family: ${escapeRe(heiti)}`).test(out), "H1 黑体应当出现在 h1 规则里");
assert(new RegExp(`\\.ed-doc \\.ed-body h2 \\{[^}]*font-family: ${escapeRe(heiti)}`).test(out), "H2 黑体应当出现在 h2 规则里");
assert(new RegExp(`\\.ed-doc \\.ed-body h1 \\{[^}]*font-size: 22pt`).test(out), "H1 字号应当独立于正文");
// 文档默认字体挂在正文根上：没单独设字体的标题/表格/列表继承的是它，而不是正文段落的字体
assert(
  new RegExp(`\\.ed-doc \\.ed-body \\{[^}]*font-family: ${escapeRe(times)}`).test(out),
  "文档默认字体应当挂在正文根上",
);
assert(
  new RegExp(`\\.ed-doc \\.ed-body h3 \\{[^}]*font-family: ${escapeRe(times)}`).test(out),
  "没单独设字体的 H3 应当落到文档默认字体，而不是跟着正文变成仿宋",
);

// 打印：纸张与页边距一起导出，否则「导出后另存为 PDF」会退回浏览器默认纸张
assert(/@page \{ size: 210mm 297mm;/.test(out), "导出应当带上 @page 纸张尺寸");

// 字体清单：换台机器打开发现字体不对时，靠它排查依赖了哪些字体
const used = collectUsedFonts(setup, bodyHtml);
assert(used.includes(fangsong) && used.includes(heiti), "字体清单应当收集页面设置里的字体");
assert(used.includes(kaiti), "字体清单应当把正文内联的字体还原成完整字体栈（HTML 实体要先解码）");
assert(out.includes("<!-- fonts:"), "导出头部应当写入字体清单注释");

// 未设字体时不该凭空塞一个：留空即继承，导出里不出现空的 font-family
const bare = buildExportHtml(structuredClone(DEFAULT_PAGE_SETUP), "<p>纯默认</p>");
assert(!/font-family:\s*[;}]/.test(bare), "未设置字体时不应输出空的 font-family 声明");

editor.destroy();

if (failures > 0) {
  console.error(`\n${failures} 项断言失败`);
  process.exit(1);
}
console.log("✓ 导出字体链路：编辑器选区字体/字号、正文与各级标题字体、@page、字体清单 全部通过");
