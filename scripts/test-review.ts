// 单测：审阅层的导航与审阅流
// 覆盖「游标跟随光标」「⌘↩ 处理完自动前进到下一处」「第 n/N 指示」这几处
// 纯 DOM 逻辑 —— 它们出错时页面不会报错，只会让审阅手感悄悄退化，必须锁住。
import { JSDOM } from "jsdom";

const FIXTURE = `<!DOCTYPE html><html><body>
<div id="root"></div>
<div class="review-bar" id="review-bar" hidden>
  <span class="count" id="review-count">0</span>
  <button id="review-prev">‹</button>
  <span class="pos" id="review-pos"></span>
  <button id="review-next">›</button>
  <button id="review-accept-all">全部采纳</button>
  <button id="review-reject-all">全部拒绝</button>
</div>
<div class="decision" id="decision" hidden>
  <span id="decision-kind"></span><span id="decision-reason"></span><span id="decision-meta"></span>
  <button id="decision-reject"></button><button id="decision-accept"></button><button id="decision-close"></button>
</div>
<div class="toast" id="toast" hidden></div>
</body></html>`;

const dom = new JSDOM(FIXTURE, { pretendToBeVisual: true });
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
const { AiSuggestion, listSuggestions } = await import(
  "../frond-client/src/client/editor/ai-suggestion.js"
);
const { ReviewLayer } = await import("../frond-client/src/client/ui/review.js");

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
  extensions: [StarterKit, AiSuggestion],
  // 第 4 段永远不挂建议，用来测试"光标不在任何改动上"的分支
  content:
    "<p>第一段原文内容</p><p>第二段原文内容</p><p>第三段原文内容</p><p>末段没有改动</p>",
});

// jsdom 没有真实排版，坐标与焦点都要打桩；审阅层的位置计算不在本测试范围内
editor.view.coordsAtPos = () =>
  ({ left: 10, right: 10, top: 10, bottom: 20 }) as any;
Object.defineProperty(editor, "isFocused", {
  get: () => true,
  configurable: true,
});

const review = new ReviewLayer(editor, () => new DOMRect(0, 0, 1000, 800));
const pos = (): string =>
  document.getElementById("review-pos")!.textContent ?? "";

/** 在前 3 段里各挂一条 replace 建议，末段留空 */
function seed(): void {
  editor.commands.rejectAllSuggestions();
  const doc = editor.state.doc;
  const all: Array<[number, number]> = [];
  doc.descendants((node, p) => {
    if (node.type.name === "paragraph" && node.textContent)
      all.push([p + 1, p + 1 + node.content.size]);
    return true;
  });
  const targets = all.slice(0, 3);
  // 从后往前提案，避免前面的插入让后面的位置失效
  [...targets].reverse().forEach(([from, to], i) => {
    editor.commands.proposeEdit({
      id: `s${targets.length - i}`,
      kind: "replace",
      from,
      to,
      html: `<p>新文 ${targets.length - i}</p>`,
      block: false,
      reason: `理由 ${targets.length - i}`,
    });
  });
}

section("导航基础");
seed();
assert(listSuggestions(editor).length === 3, "登记了 3 条建议");
review.refresh();
assert(
  document.getElementById("review-bar")!.hidden === false,
  "底部导航条已展开",
);
assert(
  document.getElementById("review-count")!.textContent === "3",
  "计数显示 3",
);

review.focusIndex(0);
assert(pos() === "1/3", "跳到第 1 处时指示为 1/3");
review.stepBy(1);
assert(pos() === "2/3", "› 前进到 2/3");
review.stepBy(-1);
assert(pos() === "1/3", "‹ 回退到 1/3");
review.stepBy(-1);
assert(pos() === "3/3", "在首处再按 ‹ 环绕到末处");

section("游标跟随光标");
review.focusIndex(0);
// 模拟用户直接把光标点进第 3 处改动，而不是用 ‹ ›
const third = listSuggestions(editor)[2];
editor.commands.setTextSelection(third.newFrom);
review.refresh();
assert(pos() === "3/3", "光标点进第 3 处后，导航游标同步为 3/3");
review.stepBy(1);
assert(pos() === "1/3", "此时按 › 从第 3 处环绕到第 1 处，而不是跳回无关位置");

section("⌘↩ 连按一路审完");
seed();
review.refresh();
review.focusIndex(0);
const firstId = listSuggestions(editor)[0].id;
review.acceptFocusedOrJump();
assert(listSuggestions(editor).length === 2, "第一次 ⌘↩ 采纳掉 1 处");
assert(
  !listSuggestions(editor).some((s) => s.id === firstId),
  "被采纳的正是当时定位的那一处",
);
assert(pos() === "1/2", "自动前进：光标已落在剩下的第 1 处上");
review.acceptFocusedOrJump();
assert(
  listSuggestions(editor).length === 1,
  "再按一次又采纳 1 处，无需手动找下一处",
);
review.rejectFocusedOrJump();
assert(listSuggestions(editor).length === 0, "⌘⌫ 拒绝掉最后一处");
assert(
  document.getElementById("review-bar")!.hidden === true,
  "全部审阅完后导航条自动收起",
);

section("光标不在改动上时先跳转、不误伤");
seed();
// 把光标放进末段——那里没有任何改动
const lastPara = editor.state.doc.child(editor.state.doc.childCount - 1);
editor.commands.setTextSelection(
  editor.state.doc.content.size - lastPara.content.size,
);
review.refresh();
assert(pos() === "–/3", "光标不在任何改动上时指示为 –/3");
review.acceptFocusedOrJump();
assert(
  listSuggestions(editor).length === 3,
  "第一次 ⌘↩ 只跳转定位，不采纳任何改动",
);
review.acceptFocusedOrJump();
assert(listSuggestions(editor).length === 2, "再按一次才真正采纳");

console.log(failures === 0 ? "\n所有断言通过 ✓" : `\n${failures} 个断言失败 ✗`);
process.exit(failures === 0 ? 0 : 1);
