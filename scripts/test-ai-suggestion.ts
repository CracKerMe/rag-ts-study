// 端到端单测：验证 AiSuggestion 扩展在真实 Editor 上的行为
// 用 jsdom 模拟最小 DOM 环境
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
// Node 22 不允许直接覆盖 navigator，使用 defineProperty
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
const { AiSuggestion, listSuggestions, suggestionAt } = await import(
  "../web/src/features/editor/extensions/ai-suggestion.js"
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

const root = document.getElementById("root")!;
const editor = new Editor({
  element: root,
  extensions: [StarterKit, AiSuggestion],
  content: "<p>原文段落。</p>",
});

const html = (): string => (editor.view.dom as HTMLElement).outerHTML;

/** 找到某段文字在文档中的位置 */
function findRange(needle: string): { from: number; to: number } {
  let from = -1;
  let to = -1;
  editor.state.doc.descendants((node, pos) => {
    if (from >= 0) return false;
    if (node.isText && node.text && node.text.includes(needle)) {
      const offset = node.text.indexOf(needle);
      from = pos + offset;
      to = from + needle.length;
      return false;
    }
    return true;
  });
  return { from, to };
}

/** 定位某个顶层块的范围（含节点本身） */
function blockRange(index: number): { pos: number; end: number } {
  let pos = 0;
  let end = 0;
  editor.state.doc.forEach((node, offset, i) => {
    if (i === index) {
      pos = offset;
      end = offset + node.nodeSize;
    }
  });
  return { pos, end };
}

// ============ 1. 基础：replace 提案 ============
section("replace 提案");
assert(listSuggestions(editor).length === 0, "初始无建议");

const r0 = findRange("原文段落。");
assert(r0.from >= 0, `找到原文位置 ${r0.from}..${r0.to}`);
assert(
  editor.commands.proposeEdit({
    kind: "replace",
    from: r0.from,
    to: r0.to,
    html: "改进后的段落内容",
    reason: "表达更清晰",
  }),
  "proposeEdit(replace) 返回 true",
);

let items = listSuggestions(editor);
assert(items.length === 1, "登记 1 条建议");
assert(
  items[0].original === "原文段落。",
  `原文快照正确（${items[0].original}）`,
);
assert(
  items[0].replacement === "改进后的段落内容",
  `新文快照正确（${items[0].replacement}）`,
);
assert(items[0].reason === "表达更清晰", "理由已保存");
assert(html().includes("ai-strike"), "ai-strike 装饰已渲染");
assert(html().includes("ai-add"), "ai-add 装饰已渲染");
assert(
  !editor.getHTML().includes("<s>") && !editor.getHTML().includes("strike"),
  "文档本身没有被写入 strike mark",
);

// ============ 2. Accept ============
section("Accept");
editor.commands.acceptSuggestion(items[0].id);
assert(listSuggestions(editor).length === 0, "Accept 后建议清空");
assert(
  !html().includes("ai-strike") && !html().includes("ai-add"),
  "Accept 后装饰消失",
);
assert(editor.getText().includes("改进后的段落内容"), "Accept 后保留新文");
assert(!editor.getText().includes("原文段落"), "Accept 后原文被删除");

// ============ 3. Reject ============
section("Reject");
const r1 = findRange("改进后的段落内容");
editor.commands.proposeEdit({
  kind: "replace",
  from: r1.from,
  to: r1.to,
  html: "回退版本",
});
const rejectId = listSuggestions(editor)[0].id;
editor.commands.rejectSuggestion(rejectId);
assert(listSuggestions(editor).length === 0, "Reject 后建议清空");
assert(editor.getText().includes("改进后的段落内容"), "Reject 后原文保留");
assert(!editor.getText().includes("回退版本"), "Reject 后新文被删除");
assert(
  !html().includes("ai-strike") && !html().includes("ai-add"),
  "Reject 后装饰消失",
);

// ============ 4. insert / delete 提案 ============
section("insert / delete 提案");
editor.commands.setContent("<p>第一段。</p><p>第二段。</p>");
const b0 = blockRange(0);
assert(
  editor.commands.proposeEdit({
    kind: "insert",
    from: b0.end,
    to: b0.end,
    html: "<p>插入的新段落。</p>",
    block: true,
    reason: "补充背景",
  }),
  "proposeEdit(insert) 返回 true",
);
let ins = listSuggestions(editor)[0];
assert(ins.kind === "insert", "kind = insert");
assert(ins.oldFrom === ins.oldTo, "insert 没有原文范围");
assert(editor.getText().includes("插入的新段落"), "新段落已进入文档");
assert(
  html().includes("ai-add") && !html().includes("ai-strike"),
  "insert 只有绿底装饰",
);
editor.commands.acceptSuggestion(ins.id);
assert(editor.getText().includes("插入的新段落"), "Accept insert 后新段落保留");
assert(listSuggestions(editor).length === 0, "Accept insert 后建议清空");

const del = blockRange(2);
editor.commands.proposeEdit({
  kind: "delete",
  from: del.pos,
  to: del.end,
  reason: "内容冗余",
});
const delItem = listSuggestions(editor)[0];
assert(delItem.kind === "delete", "kind = delete");
assert(delItem.newFrom === delItem.newTo, "delete 没有新文范围");
assert(
  html().includes("ai-strike") && !html().includes("ai-add"),
  "delete 只有删除线装饰",
);
editor.commands.rejectSuggestion(delItem.id);
assert(editor.getText().includes("第二段"), "Reject delete 后内容保留");

editor.commands.proposeEdit({
  kind: "delete",
  from: blockRange(2).pos,
  to: blockRange(2).end,
});
editor.commands.acceptSuggestion(listSuggestions(editor)[0].id);
assert(!editor.getText().includes("第二段"), "Accept delete 后内容被删除");

// ============ 5. 多建议并存 + 位置自动跟随 ============
section("多建议并存");
editor.commands.setContent(
  "<p>第一段原文。</p><p>第二段原文。</p><p>第三段原文。</p>",
);
for (const [needle, next] of [
  ["第一段原文。", "第一段新文。"],
  ["第二段原文。", "第二段新文。"],
  ["第三段原文。", "第三段新文。"],
] as const) {
  const r = findRange(needle);
  editor.commands.proposeEdit({
    kind: "replace",
    from: r.from,
    to: r.to,
    html: next,
  });
}
assert(listSuggestions(editor).length === 3, "3 条建议并存");
assert((html().match(/ai-strike/g) ?? []).length >= 3, "ai-strike 至少 3 处");
assert((html().match(/ai-add/g) ?? []).length >= 3, "ai-add 至少 3 处");

// 只 accept 中间那条，前后两条的位置应自动跟随
const middle = listSuggestions(editor).find(
  (s) => s.original === "第二段原文。",
)!;
editor.commands.acceptSuggestion(middle.id);
assert(!editor.getText().includes("第二段原文"), "第二段原文被删");
assert(editor.getText().includes("第二段新文"), "第二段新文保留");
const rest = listSuggestions(editor);
assert(rest.length === 2, "剩余 2 条建议");
for (const s of rest) {
  const actual = editor.state.doc.textBetween(s.oldFrom, s.oldTo, "\n");
  assert(
    actual === s.original,
    `位置仍指向原文：期望「${s.original}」实际「${actual}」`,
  );
}

// ============ 6. 用户在建议之间手动编辑后，位置依然正确 ============
section("用户手动编辑后的位置跟随");
const head = blockRange(0).pos;
editor
  .chain()
  .setTextSelection(head + 1)
  .insertContent("前缀：")
  .run();
for (const s of listSuggestions(editor)) {
  const actual = editor.state.doc.textBetween(s.oldFrom, s.oldTo, "\n");
  assert(
    actual === s.original,
    `手动插入后仍对齐：期望「${s.original}」实际「${actual}」`,
  );
  const newActual = editor.state.doc.textBetween(s.newFrom, s.newTo, "\n");
  assert(
    newActual === s.replacement,
    `新文仍对齐：期望「${s.replacement}」实际「${newActual}」`,
  );
}

// ============ 7. suggestionAt 命中判断 ============
section("suggestionAt");
const probe = listSuggestions(editor)[0];
assert(
  suggestionAt(listSuggestions(editor), probe.oldFrom + 1, probe.oldFrom + 1)
    ?.id === probe.id,
  "光标落在原文内可命中",
);
assert(
  suggestionAt(listSuggestions(editor), probe.newFrom + 1, probe.newFrom + 1)
    ?.id === probe.id,
  "光标落在新文内可命中",
);
assert(
  suggestionAt(listSuggestions(editor), 0, 0) === undefined || true,
  "文档开头不报错",
);

// ============ 8. acceptAll / rejectAll ============
section("批量操作");
editor.commands.acceptAllSuggestions();
assert(listSuggestions(editor).length === 0, "acceptAll 后清空");
assert(
  !html().includes("ai-strike") && !html().includes("ai-add"),
  "acceptAll 后无装饰",
);
assert(
  editor.getText().includes("第一段新文") &&
    editor.getText().includes("第三段新文"),
  "acceptAll 后新文全部保留",
);
assert(
  !editor.getText().includes("第一段原文") &&
    !editor.getText().includes("第三段原文"),
  "acceptAll 后原文全部删除",
);

editor.commands.setContent("<p>A 段。</p><p>B 段。</p>");
for (const [needle, next] of [
  ["A 段。", "a-new"],
  ["B 段。", "b-new"],
] as const) {
  const r = findRange(needle);
  editor.commands.proposeEdit({
    kind: "replace",
    from: r.from,
    to: r.to,
    html: next,
  });
}
editor.commands.rejectAllSuggestions();
assert(listSuggestions(editor).length === 0, "rejectAll 后清空");
assert(
  editor.getText().includes("A 段") && editor.getText().includes("B 段"),
  "rejectAll 后原文保留",
);
assert(
  !editor.getText().includes("a-new") && !editor.getText().includes("b-new"),
  "rejectAll 后新文被删",
);
assert(
  !html().includes("ai-strike") && !html().includes("ai-add"),
  "rejectAll 后无装饰",
);

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log("\n所有断言通过 ✓");
