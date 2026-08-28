// 单测：行内自动续写
// 覆盖两处最容易出事的地方——
//   1) 触发条件：什么时候该冒出幽灵文字、什么时候绝不能冒（误触发比不触发更烦人）
//   2) 模型输出清洗：模型爱加引号、代码围栏、复述原文，直接插进正文会破坏文档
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
g.requestAnimationFrame = (cb: FrameRequestCallback) =>
  setTimeout(() => cb(0), 0) as any;
g.cancelAnimationFrame = (id: number) => clearTimeout(id) as any;
g.DOMRect = dom.window.DOMRect;
g.Range = dom.window.Range;
g.getSelection = () => null;

const { Editor } = await import("@tiptap/core");
const { default: StarterKit } = await import("@tiptap/starter-kit");
const { AiCompletion, currentCompletion } = await import(
  "../web/src/features/editor/extensions/ai-completion.js"
);
const { Citation } = await import(
  "../web/src/features/editor/extensions/citation.js"
);
const { completionContextAt } = await import(
  "../web/src/features/editor/extensions/inline-completion.js"
);
const { sanitizeCompletion } = await import("../src/complete.js");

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

const editor = new Editor({
  element: document.getElementById("root")!,
  extensions: [StarterKit, AiCompletion, Citation],
  content:
    "<h2>第二季度复盘</h2>" +
    "<p>本季度营收同比增长 12%，增量主要来自华东区</p>" +
    "<p>短</p>" +
    "<ul><li>物流成本上升</li></ul>" +
    "<pre><code>const a = 1</code></pre>",
});

/** 找到第 n 个指定类型节点的正文起止位置 */
function rangeOf(type: string, nth = 0): { from: number; to: number } {
  const hits: Array<{ from: number; to: number }> = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === type)
      hits.push({ from: pos + 1, to: pos + 1 + node.content.size });
    return true;
  });
  return hits[nth];
}

section("该触发的时候");
const para = rangeOf("paragraph", 0);
editor.commands.setTextSelection(para.to);
const ctx = completionContextAt(editor);
assert(ctx !== null, "光标停在长段落末尾时给出续写上下文");
assert(ctx?.pos === para.to, "插入点就是光标位置");
assert(ctx?.before.endsWith("增量主要来自华东区"), "before 以光标前的正文结尾");
assert(ctx?.heading === "第二季度复盘", "带上了最近的上级标题作为小节上下文");
assert((ctx?.before.length ?? 0) <= 1200, "before 已截断到 1200 字以内");

section("不该触发的时候");
editor.commands.setTextSelection(para.from + 3);
assert(
  completionContextAt(editor) === null,
  "光标在段落中间时不触发（幽灵文字只能往后接）",
);

editor.commands.setTextSelection({ from: para.from, to: para.to });
assert(
  completionContextAt(editor) === null,
  "有选区时不触发（那是 ⌘K / 浮动条的场景）",
);

const short = rangeOf("paragraph", 1);
editor.commands.setTextSelection(short.to);
assert(
  completionContextAt(editor) === null,
  "段落太短时不触发，不打扰刚起手的写作",
);

const code = rangeOf("codeBlock", 0);
editor.commands.setTextSelection(code.to);
assert(completionContextAt(editor) === null, "代码块里不触发");

const heading = rangeOf("heading", 0);
editor.commands.setTextSelection(heading.to);
assert(completionContextAt(editor) === null, "标题末尾不触发");

section("幽灵文字的生命周期");
editor.commands.setTextSelection(para.to);
editor.commands.setCompletion({ text: "，环比持平。", pos: para.to });
assert(currentCompletion(editor)?.text === "，环比持平。", "幽灵文字已挂上");
assert(
  editor.getText().includes("，环比持平。") === false,
  "幽灵文字不进文档正文",
);

editor.commands.setTextSelection(para.from);
assert(currentCompletion(editor) === null, "光标一动，这条猜测立即作废");

editor.commands.setTextSelection(para.to);
editor.commands.setCompletion({ text: "，环比持平。", pos: para.to });
editor.commands.insertContentAt(para.to, "啊");
assert(currentCompletion(editor) === null, "继续打字，这条猜测立即作废");

section("Tab 采纳");
const para2 = rangeOf("paragraph", 0);
editor.commands.setTextSelection(para2.to);
editor.commands.setCompletion({ text: "，环比持平。", pos: para2.to });
const accepted = editor.commands.acceptCompletion();
assert(accepted, "acceptCompletion 返回 true");
assert(editor.getText().includes("，环比持平。"), "采纳后文本真正写进了文档");
assert(currentCompletion(editor) === null, "采纳后幽灵文字随即清空");
assert(
  editor.state.selection.from === para2.to + 6,
  "光标落在续写末尾，可以接着往下写",
);
assert(
  editor.commands.acceptCompletion() === false,
  "没有续写时 acceptCompletion 返回 false —— Tab 交还给列表缩进",
);

section("引用锚点");
const para3 = rangeOf("paragraph", 0);
const sources = [{ docId: "d1", filename: "周报.md", chunkIndex: 0, snippet: "华东区增量数据……" }];
editor.commands.setTextSelection(para3.to);
editor.commands.setCompletion({ text: "，环比持平。", pos: para3.to, sources });
editor.commands.acceptCompletion();
editor.commands.setTextSelection(para3.to + 1);
assert(
  editor.isActive("citation"),
  "有依据的续写被采纳后，插入的文字带上了引用标记",
);
const html = editor.getHTML();
assert(html.includes("citation-anchor"), "引用标记渲染成了 citation-anchor 节点");
assert(/d1/.test(html), "引用标记里带着来源的 docId");

const para4 = rangeOf("paragraph", 0);
editor.commands.setTextSelection(para4.to);
editor.commands.setCompletion({ text: "，同比持平。", pos: para4.to });
editor.commands.acceptCompletion();
assert(
  !editor.isActive("citation"),
  "没有依据的续写被采纳后，不带引用标记",
);

section("模型输出清洗");
const before = "本季度营收同比增长 12%";
assert(
  sanitizeCompletion("，主要来自华东区。", before) === "，主要来自华东区。",
  "正常输出原样保留",
);
assert(
  sanitizeCompletion('"，主要来自华东区。"', before) === "，主要来自华东区。",
  "脱掉整体包裹的引号",
);
assert(
  sanitizeCompletion("```\n，主要来自华东区。\n```", before) ===
    "，主要来自华东区。",
  "去掉代码块围栏",
);
assert(
  sanitizeCompletion("第一句。\n第二句。", before) === "第一句。",
  "多行输出只取第一行（行内展示放不下第二段）",
);
assert(
  sanitizeCompletion("本季度营收同比增长 12%，主要来自华东区。", before) ===
    "，主要来自华东区。",
  "模型复述了原文时，去掉重复的前缀",
);
assert(sanitizeCompletion("   ", before) === "", "空白输出归一成空串");
const long = sanitizeCompletion("这是一段很长的续写。".repeat(12), before);
assert(long.length <= 60, `超长输出被截断到 60 字以内（实得 ${long.length}）`);
assert(long.endsWith("。"), "截断落在句末标点上，不会切出半个词");
assert(
  sanitizeCompletion("  接着说。", "已经有空格 ") === "接着说。",
  "上文末尾已有空白时不再补前导空格",
);

console.log(failures === 0 ? "\n所有断言通过 ✓" : `\n${failures} 个断言失败 ✗`);
process.exit(failures === 0 ? 0 : 1);
