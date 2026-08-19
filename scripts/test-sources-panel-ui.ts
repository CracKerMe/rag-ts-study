// 单测：来源面板 UI 重构后的渲染结构与交互状态
// 覆盖：自定义 checkbox（.cb）结构、类型徽章、全选 checked/indeterminate、
// 启用计数 chip 三态、删除按钮 SVG 化、toggleAll 联动。
import { JSDOM } from "jsdom";

const FIXTURE = `<!DOCTYPE html><html><body>
<div class="sources-toolbar">
  <button class="btn ghost" id="sources-add">＋ 添加来源</button>
  <span class="spacer"></span>
  <span class="sources-count" id="sources-count" role="status" hidden></span>
</div>
<p class="sources-hint">勾选的来源参与 Agent 检索，未勾选会被排除</p>
<label class="select-all" id="sources-select-all-wrap" hidden>
  <span class="cb">
    <input type="checkbox" id="sources-select-all" aria-label="全选来源" />
    <span class="cb-box">
      <svg class="check" viewBox="0 0 24 24"><path d="m5 12 4.5 4.5L19 7"/></svg>
      <svg class="dash" viewBox="0 0 24 24"><path d="M5 12h14"/></svg>
    </span>
  </span>
  <span class="select-all-text">全选</span>
</label>
<div class="sources-list" id="sources-list"></div>
<input type="file" id="sources-file-input" hidden />
<div class="toast" id="toast" hidden></div>
</body></html>`;

const dom = new JSDOM(FIXTURE, { pretendToBeVisual: true, url: "http://localhost/" });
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
g.CSS = dom.window.CSS;
g.fetch = async (input: string | URL | Request) => {
  const url = String(input);
  if (url === "/sources") {
    return {
      ok: true,
      json: async () => ({
        sources: [
          { source: "年度报告-2026.pdf", chunks: 12, createdAt: "2026-08-01T00:00:00Z" },
          { source: "差旅报销标准.docx", chunks: 4, createdAt: "2026-07-20T00:00:00Z" },
          { source: "会议纪要.md", chunks: 8, createdAt: "2026-08-10T00:00:00Z" },
        ],
      }),
    };
  }
  throw new Error(`unexpected fetch: ${url}`);
};

const { SourcesPanel } = await import(
  "../frond-client/src/client/ui/sources-panel.js"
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

const panel = new SourcesPanel({ onChange: () => {}, onPreview: () => {} });
await panel.refresh();

const list = document.querySelector("#sources-list") as HTMLElement;
const selectAllWrap = document.querySelector("#sources-select-all-wrap") as HTMLLabelElement;
const selectAllInput = document.querySelector("#sources-select-all") as HTMLInputElement;
const countEl = document.querySelector("#sources-count") as HTMLElement;
const rows = (): HTMLElement[] => [...list.querySelectorAll(".source-row")] as HTMLElement[];

section("渲染结构：统一自定义 checkbox 与类型徽章");
assert(rows().length === 3, `列表渲染 3 行（实得 ${rows().length}）`);
const r0 = rows()[0];
assert(
  r0.querySelector("label.cb > input[type=checkbox]") !== null,
  "来源行 checkbox 包在 label.cb 里（可点击热区扩大）",
);
assert(
  r0.querySelector("label.cb .cb-box svg.check") !== null &&
    r0.querySelector("label.cb .cb-box svg.dash") !== null,
  "cb-box 内含 check/dash 两个 SVG（勾选与 indeterminate 复用同一组件）",
);
const badge = r0.querySelector(".source-type");
assert(badge !== null && badge.classList.contains("t-pdf") && badge.textContent === "PDF", "pdf 来源显示红色类型徽章 PDF");
const badge2 = rows()[1].querySelector(".source-type");
assert(badge2 !== null && badge2.classList.contains("t-docx") && badge2.textContent === "DOCX", "docx 来源显示蓝色类型徽章 DOCX");
const badge3 = rows()[2].querySelector(".source-type");
assert(badge3 !== null && badge3.classList.contains("t-md") && badge3.textContent === "MD", "md 来源显示灰色类型徽章 MD");

section("全选与计数：初始全启用");
assert(selectAllWrap.hidden === false, "有数据时全选行可见");
assert(selectAllInput.checked === true, "全部启用时全选为勾选态");
assert(selectAllInput.indeterminate === false, "全部启用时无 indeterminate");
assert(countEl.hidden === false && countEl.textContent === "3/3 已启用", `计数显示 3/3 已启用（实得「${countEl.textContent}」）`);
assert(!countEl.classList.contains("partial") && !countEl.classList.contains("none"), "全启用时计数 chip 无 partial/none 态");

section("部分启用：indeterminate 与 partial 计数");
const firstCb = r0.querySelector("label.cb input") as HTMLInputElement;
firstCb.checked = false;
firstCb.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
assert(r0.classList.contains("off"), "关闭单个来源后该行进入 off 态");
assert(selectAllInput.checked === false && selectAllInput.indeterminate === true, "部分启用时全选进入 indeterminate 横杠态");
assert(countEl.textContent === "2/3 已启用", `计数更新为 2/3 已启用（实得「${countEl.textContent}」）`);
assert(countEl.classList.contains("partial"), "部分启用时计数 chip 带 partial 态");

section("toggleAll：全选 -> 全启用");
selectAllInput.checked = true;
selectAllInput.indeterminate = false;
selectAllInput.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
assert(rows().every((r) => !r.classList.contains("off")), "点全选后所有来源行回到启用态");
assert(countEl.textContent === "3/3 已启用", "全选后计数回到 3/3 已启用");
assert(selectAllInput.checked === true && selectAllInput.indeterminate === false, "全选后 checkbox 为勾选态");

section("toggleAll：再点一次 -> 全部关闭");
selectAllInput.checked = false;
selectAllInput.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
assert(rows().every((r) => r.classList.contains("off")), "取消全选后所有来源行进入 off 态");
assert(countEl.classList.contains("none") && countEl.textContent === "0/3 已启用", "全关时计数 chip 带 none 态并显示 0/3");

section("删除按钮 SVG 化");
const delBtn = r0.querySelector(".source-del");
assert(delBtn !== null && delBtn.querySelector("svg") !== null, "删除按钮使用 SVG 图标");
assert(!(delBtn?.textContent ?? "").includes("✕"), "删除按钮不再用文本 ✕");
assert(delBtn?.getAttribute("aria-label") === "删除来源", "删除按钮保留无障碍标签");

console.log(failures === 0 ? "\n所有断言通过 ✓" : `\n${failures} 个断言失败 ✗`);
process.exit(failures === 0 ? 0 : 1);
