// 单测：表格行/列管理命令（client/editor/setup.ts 的 buildCommandMap 封装）
// 用 jsdom + 真实 Editor 验证：插入表格 → 增删行/列 → 删除表格全链路，
// 以及 isActive('table') 作为「表格编辑」下拉显隐依据的正确性。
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
g.requestAnimationFrame = (cb: FrameRequestCallback) =>
  setTimeout(() => cb(0), 0) as any;
g.cancelAnimationFrame = (id: number) => clearTimeout(id) as any;
g.DOMRect = dom.window.DOMRect;
g.Range = dom.window.Range;
g.getSelection = () => null;

const { Editor } = await import("@tiptap/core");
const { default: StarterKit } = await import("@tiptap/starter-kit");
const { default: Table } = await import("@tiptap/extension-table");
const { default: TableRow } = await import("@tiptap/extension-table-row");
const { default: TableHeader } = await import("@tiptap/extension-table-header");
const { default: TableCell } = await import("@tiptap/extension-table-cell");
const { buildCommandMap } = await import(
  "../web/src/features/editor/lib/editor-setup.js"
);

let failures = 0;
function assert(cond: any, msg: string): void {
  if (cond) {
    console.log("✓", msg);
  } else {
    console.error("❌", msg);
    failures++;
  }
}
function section(title: string): void {
  console.log(`\n── ${title} ──`);
}

const root = document.getElementById("root")!;
const editor = new Editor({
  element: root,
  extensions: [
    StarterKit,
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
  ],
  content: "<p>表格前的段落。</p>",
});

const cmds = buildCommandMap(editor, {
  setLink: () => {},
  insertImage: () => {},
});

/** 读取文档中第一张表格的行列数；没有表格时返回 null */
function tableShape(): { rows: number; cols: number } | null {
  let shape: { rows: number; cols: number } | null = null;
  editor.state.doc.descendants((node) => {
    if (!shape && node.type.name === "table") {
      const rows = node.childCount;
      shape = { rows, cols: rows > 0 ? node.child(0).childCount : 0 };
      return false;
    }
    return !shape;
  });
  return shape;
}

// ============ 1. 初始无表格 / 光标在表格外 ============
section("初始状态");
assert(tableShape() === null, "初始文档没有表格");
assert(
  editor.isActive("table") === false,
  "光标在表格外时 isActive(table)=false（表格下拉应隐藏）",
);

// ============ 2. 插入表格 ============
section("插入表格");
cmds.table();
assert(tableShape()?.rows === 3 && tableShape()?.cols === 3, "插入 3x3 表格");
assert(
  editor.isActive("table") === true,
  "光标进入表格后 isActive(table)=true（表格下拉应显示）",
);

// ============ 3. 增行增列 ============
section("增行增列");
cmds.addRowAfter();
assert(tableShape()?.rows === 4, "addRowAfter 行数 +1 → 4");
cmds.addColumnAfter();
assert(tableShape()?.cols === 4, "addColumnAfter 列数 +1 → 4");
cmds.addRowBefore();
assert(tableShape()?.rows === 5, "addRowBefore 行数 +1 → 5");
cmds.addColumnBefore();
assert(tableShape()?.cols === 5, "addColumnBefore 列数 +1 → 5");

// ============ 4. 删行删列 ============
section("删行删列");
cmds.deleteRow();
assert(tableShape()?.rows === 4, "deleteRow 行数 -1 → 4");
cmds.deleteColumn();
assert(tableShape()?.cols === 4, "deleteColumn 列数 -1 → 4");

// ============ 5. 删除表格 ============
section("删除表格");
cmds.deleteTable();
assert(tableShape() === null, "deleteTable 后表格消失");
assert(editor.isActive("table") === false, "删除后 isActive(table)=false");
assert(editor.getText().includes("表格前的段落"), "表格外的段落不受影响");

// ============ 6. 命令在表格外安全执行 ============
section("表格外安全");
const before = tableShape();
cmds.deleteRow(); // 光标不在表格内：tiptap 应拒绝并返回 false，不破坏文档
assert(tableShape() === before, "表格外执行 deleteRow 不产生副作用");

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log("\n所有断言通过 ✓");
