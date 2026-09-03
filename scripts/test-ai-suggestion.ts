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
const { Citation, scanCitations, summarizeProvenance } = await import(
  "../web/src/features/editor/extensions/citation.js"
);
const { CitationStale, citationStalePluginKey } = await import(
  "../web/src/features/editor/extensions/citation-stale.js"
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

// ============ 引用角标：Accept 时把"依据哪份资料"钉进正文 ============
// 单独建一个带 Citation 的 editor——上面那个 editor 的 schema 里没有 citation mark，
// addCitationMark 会静默跳过（这本身也是刻意的容错），测不出真实行为。
section("引用角标");

const citeRoot = document.createElement("div");
document.body.appendChild(citeRoot);
const citeEditor = new Editor({
  element: citeRoot,
  extensions: [StarterKit, AiSuggestion, Citation, CitationStale],
  content: "<p>本季度营收持平。</p><p>毛利率未披露。</p>",
});

const citeSources = [
  {
    docId: "doc-a",
    filename: "年报.pdf",
    chunkIndex: 3,
    snippet: "2024 Q3 营收 12.4 亿元，同比增长 12%。",
    sourceProjectId: "common",
    version: 2,
  },
];

/** 在 citeEditor 里定位一段文字 */
function citeRange(needle: string): { from: number; to: number } {
  let from = -1;
  let to = -1;
  citeEditor.state.doc.descendants((node, pos) => {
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

const c1 = citeRange("营收持平");
citeEditor.commands.proposeEdit({
  kind: "replace",
  from: c1.from,
  to: c1.to,
  html: "营收同比增长 12%",
  reason: "与知识库口径不一致",
  sources: citeSources,
});
assert(
  !citeEditor.getHTML().includes("citation-anchor"),
  "提案待审阅期间不写引用角标（Accept 才是真正落笔）",
);

citeEditor.commands.acceptSuggestion(listSuggestions(citeEditor)[0].id);
const citedHtml = citeEditor.getHTML();
assert(citedHtml.includes("citation-anchor"), "Accept 后新文带上了引用角标");
assert(citedHtml.includes("doc-a"), "角标里存了来源 docId");
assert(citedHtml.includes("年报.pdf"), "角标里存了展示用文件名");
assert(
  citeEditor.getText().includes("营收同比增长 12%"),
  "Accept 后新文正常保留",
);
assert(
  !citeEditor.getText().includes("营收持平"),
  "Accept 后原文正常删除",
);

// 没有来源的改动不应该凭空长出角标——"有依据"和"模型自己编的"必须在正文里可区分
const c2 = citeRange("毛利率未披露");
citeEditor.commands.proposeEdit({
  kind: "replace",
  from: c2.from,
  to: c2.to,
  html: "毛利率暂未披露",
  reason: "措辞统一",
});
citeEditor.commands.acceptSuggestion(
  listSuggestions(citeEditor).find((s: any) => s.replacement.includes("暂未披露")).id,
);
const anchorCount = (citeEditor.getHTML().match(/citation-anchor/g) ?? []).length;
assert(
  anchorCount === 1,
  `无来源的改动不产生角标（文档里仍只有 1 个，实际 ${anchorCount}）`,
);

// Reject 掉的改动同样不该留下角标残留
const c3 = citeRange("毛利率暂未披露");
citeEditor.commands.proposeEdit({
  kind: "replace",
  from: c3.from,
  to: c3.to,
  html: "毛利率 38%",
  reason: "补充数据",
  sources: citeSources,
});
citeEditor.commands.rejectSuggestion(listSuggestions(citeEditor)[0].id);
assert(
  (citeEditor.getHTML().match(/citation-anchor/g) ?? []).length === 1,
  "Reject 后不留下引用角标",
);
assert(
  !citeEditor.getText().includes("毛利率 38%"),
  "Reject 后新文被删除",
);

// acceptAll 走的是"先全部打标、再从后往前删原文"的路径，位置不能串
const citeRoot2 = document.createElement("div");
document.body.appendChild(citeRoot2);
const batchEditor = new Editor({
  element: citeRoot2,
  extensions: [StarterKit, AiSuggestion, Citation, CitationStale],
  content: "<p>甲段原文。</p><p>乙段原文。</p>",
});
for (const [needle, next] of [
  ["甲段原文。", "甲段新文。"],
  ["乙段原文。", "乙段新文。"],
] as const) {
  let from = -1;
  let to = -1;
  batchEditor.state.doc.descendants((node, pos) => {
    if (from >= 0) return false;
    if (node.isText && node.text && node.text.includes(needle)) {
      from = pos + node.text.indexOf(needle);
      to = from + needle.length;
      return false;
    }
    return true;
  });
  batchEditor.commands.proposeEdit({
    kind: "replace",
    from,
    to,
    html: next,
    sources: citeSources,
  });
}
batchEditor.commands.acceptAllSuggestions();
const batchHtml = batchEditor.getHTML();
assert(
  (batchHtml.match(/citation-anchor/g) ?? []).length === 2,
  `acceptAll 后两处都带上角标（实际 ${(batchHtml.match(/citation-anchor/g) ?? []).length}）`,
);
assert(
  batchEditor.getText().includes("甲段新文。") &&
    batchEditor.getText().includes("乙段新文。"),
  "acceptAll 后两处新文都保留",
);
assert(
  !batchEditor.getText().includes("原文"),
  "acceptAll 后原文全部删除（打标没有干扰删除的位置计算）",
);

// ============ 依据已过期：来源换版本后正文里对应的句子要能被指出来 ============
section("依据已过期");

// 角标里必须存下版本号，否则事后无从判断新旧——这是整条过期链路的地基
const anchors = scanCitations(citeEditor.state.doc);
assert(anchors.length === 1, `扫出 1 处引用角标（实际 ${anchors.length}）`);
assert(
  anchors[0].sources[0].version === 2,
  `角标里存下了引用成立时的来源版本（${anchors[0].sources[0].version}）`,
);
assert(
  anchors[0].sources[0].sourceProjectId === "common",
  "角标里存下了来源所属项目桶（公共库来源不在当前项目桶下）",
);

const staleCount = (): number =>
  (citationStalePluginKey.getState(citeEditor.state) as any)?.find().length ?? 0;

assert(staleCount() === 0, "检查之前不标任何过期");

// doc-a 换了版本：正文里依据它的那处应该被标出来
citeEditor.commands.markStaleCitations(["doc-a"]);
assert(staleCount() === 1, `来源过期后标出 1 处（实际 ${staleCount()}）`);
assert(
  citeEditor.view.dom.outerHTML.includes("citation-stale"),
  "过期标记渲染成了装饰",
);
assert(
  !citeEditor.getHTML().includes("citation-stale"),
  "过期只是装饰，没有写进文档（导出的正文不该带这种随时会被推翻的外部状态）",
);

// 不相干的来源过期不该误伤
citeEditor.commands.markStaleCitations(["doc-别的"]);
assert(staleCount() === 0, "无关来源过期不误标");

// 标记要随文档编辑漂移：在角标前面插一段，标记应该跟着走而不是留在原地
citeEditor.commands.markStaleCitations(["doc-a"]);
const beforeDeco = (citationStalePluginKey.getState(citeEditor.state) as any).find()[0];
citeEditor.commands.insertContentAt(1, "前置补充。");
const afterDeco = (citationStalePluginKey.getState(citeEditor.state) as any).find()[0];
assert(
  afterDeco && afterDeco.from === beforeDeco.from + "前置补充。".length,
  `过期标记随前置插入漂移（${beforeDeco?.from} → ${afterDeco?.from}）`,
);

citeEditor.commands.clearStaleCitations();
assert(staleCount() === 0, "clear 后标记清空");

// ============ 大纲改动地图：过期引用作为第三类标记计入 ============
section("大纲计数");

const { buildOutline } = await import("../web/src/features/editor/lib/outline.js");

const outlineRoot = document.createElement("div");
document.body.appendChild(outlineRoot);
const outlineEditor = new Editor({
  element: outlineRoot,
  extensions: [StarterKit, AiSuggestion, Citation, CitationStale],
  content:
    "<h2>第一节</h2><p>依据资料写的结论。</p><h2>第二节</h2><p>与知识库无关的段落。</p>",
});

// 给「第一节」那段打上引用角标（模拟一次已被 Accept 的、有依据的改动）
let f = -1;
let t = -1;
outlineEditor.state.doc.descendants((node: any, pos: number) => {
  if (f >= 0) return false;
  if (node.isText && node.text?.includes("依据资料写的结论")) {
    f = pos;
    t = pos + node.nodeSize;
    return false;
  }
  return true;
});
outlineEditor
  .chain()
  .setTextSelection({ from: f, to: t })
  .setCitation(citeSources)
  .run();
outlineEditor.commands.markStaleCitations(["doc-a"]);

const outline = buildOutline(outlineEditor);
assert(outline.length === 2, `大纲有 2 节（实际 ${outline.length}）`);
assert(
  outline[0].staleCitations === 1,
  `第一节记到 1 处依据已过期（实际 ${outline[0].staleCitations}）`,
);
assert(
  outline[1].staleCitations === 0,
  `第二节没有过期引用（实际 ${outline[1].staleCitations}）`,
);
assert(
  outline[0].issues === 0 && outline[0].pendingIds.length === 0,
  "过期计数独立于校对问题与待审阅改动，不会互相串台",
);

// ============ 溯源概览：引用绑定的直接副产品 ============
section("溯源概览");

const provRoot = document.createElement("div");
document.body.appendChild(provRoot);
const provEditor = new Editor({
  element: provRoot,
  extensions: [StarterKit, AiSuggestion, Citation, CitationStale],
  content: "<p>有依据的那句话。</p><p>没有依据的那句话。</p>",
});

const empty = summarizeProvenance(provEditor.state.doc);
assert(empty.citedChars === 0, "还没有角标时引用字数为 0");
assert(empty.ratio === 0, "比例为 0 而不是 NaN（除零要兜住）");
assert(empty.sources.length === 0, "来源列表为空");

let pf = -1;
let pt = -1;
provEditor.state.doc.descendants((node: any, pos: number) => {
  if (pf >= 0) return false;
  if (node.isText && node.text?.includes("有依据的那句话")) {
    pf = pos;
    pt = pos + node.nodeSize;
    return false;
  }
  return true;
});
provEditor
  .chain()
  .setTextSelection({ from: pf, to: pt })
  .setCitation([
    { docId: "doc-a", filename: "年报.pdf", chunkIndex: 3, snippet: "片段", version: 1 },
    { docId: "doc-b", filename: "口径说明.md", chunkIndex: 0, snippet: "片段", version: 1 },
  ])
  .run();

const prov = summarizeProvenance(provEditor.state.doc);
assert(prov.citedChars === "有依据的那句话。".length, `引用字数按角标范围算（${prov.citedChars}）`);
assert(
  prov.totalChars === "有依据的那句话。".length + "没有依据的那句话。".length,
  `总字数含未标注的部分（${prov.totalChars}）`,
);
assert(prov.ratio > 0.4 && prov.ratio < 0.6, `比例落在合理区间（${prov.ratio.toFixed(2)}）`);
assert(prov.sources.length === 2, `一处角标依据两份资料时两份都计入（实际 ${prov.sources.length}）`);
assert(
  prov.sources.every((s: any) => s.anchors === 1),
  "每份来源各记一次引用",
);
assert(
  prov.sources.some((s: any) => s.filename === "年报.pdf"),
  "来源带上展示用文件名，可直接写进导出说明",
);

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log("\n所有断言通过 ✓");
