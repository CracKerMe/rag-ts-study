// 单测：Agent 面板的执行轨迹折叠
// 「跑的时候摊开、跑完自动收起、出错保持展开、用户手动开合后不再自动干预」——
// 这几条纯 UI 规则出错时不会报任何错，只会让面板悄悄变难用。
import { JSDOM } from "jsdom";

const FIXTURE = `<!DOCTYPE html><html><body>
<div id="agent-thread"><div id="agent-empty"></div></div>
<div class="ctx" id="agent-ctx"></div>
<textarea id="agent-input"></textarea>
<button id="agent-send"></button>
<button id="agent-stop"></button>
<div id="agent-mode"><button data-mode="agent" class="active"></button><button data-mode="ask"></button></div>
<button id="agent-clear"></button>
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
g.CSS = dom.window.CSS;
g.requestAnimationFrame = (cb: FrameRequestCallback) =>
  setTimeout(() => cb(0), 0) as any;

const { AgentPanel } = await import(
  "../frond-client/src/client/ui/agent-panel.js"
);
type EditProposal =
  import("../frond-client/src/client/agent/protocol.js").EditProposal;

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

const hoverEvents: Array<[string, boolean]> = [];
const panel = new AgentPanel({
  onSubmit: () => {},
  onStop: () => {},
  onEditAction: () => {},
  onEditHover: (proposalId, hovering) =>
    hoverEvents.push([proposalId, hovering]),
  beforeClear: async () => true,
});

const box = (turn: any): HTMLDetailsElement =>
  turn.root.querySelector(".trace-box") as HTMLDetailsElement;
const summary = (turn: any): string =>
  (turn.root.querySelector(".trace-sum") as HTMLElement).textContent ?? "";

section("轨迹在有内容前不占位");
const t1: any = panel.startTurn();
assert(box(t1).hidden === true, "还没有任何步骤时，轨迹盒子是隐藏的");

section("跑的时候摊开并累计摘要");
t1.step(1);
assert(box(t1).hidden === false, "第一步一来轨迹就现身");
assert(box(t1).open === true, "运行中保持展开——过程可见是这个产品的卖点");
assert(summary(t1) === "1 步", "摘要显示步数");

t1.toolCall("c1", "read_blocks", { start: 0, end: 3 });
t1.toolResult("c1", "read_blocks", true, "读到 3 块");
t1.step(2);
t1.toolCall("c2", "search_knowledge", { query: "口径" });
t1.toolResult("c2", "search_knowledge", false, "检索失败");
assert(
  summary(t1) === "2 步 · 2 次工具调用 · 1 次失败",
  `摘要累计步数/调用/失败（实得「${summary(t1)}」）`,
);

section("跑完自动收起");
panel.finishTurn(t1, "完成 · 2 处改动待审阅");
assert(box(t1).open === false, "结束后轨迹自动折叠，把版面让给回答与提案");
assert(
  summary(t1) === "2 步 · 2 次工具调用 · 1 次失败",
  "折叠后摘要仍在，一眼知道跑了多少",
);

section("出错的那轮保持展开");
const t2: any = panel.startTurn();
t2.step(1);
t2.toolCall("c1", "propose_replace", { block_id: 2 });
t2.toolResult("c1", "propose_replace", false, "find 与原文不一致");
t2.setStatus("error", "执行失败：模型返回超时");
assert(box(t2).open === true, "出错时轨迹保持展开——那正是要看细节的时候");

section("尊重用户的手动开合");
const t3: any = panel.startTurn();
t3.step(1);
t3.toolCall("c1", "read_blocks", { start: 0, end: 1 });
// 用户手动点了折叠头（点击本身由 <details> 处理开合，这里只关心"锁定"语义）
(t3.root.querySelector(".trace-head") as HTMLElement).dispatchEvent(
  new dom.window.MouseEvent("click", { bubbles: true }),
);
box(t3).open = true; // 用户把它留在展开状态
panel.finishTurn(t3, "完成");
assert(box(t3).open === true, "用户手动开合过之后，结束时不再自动折叠");

section("中断的那轮也收起");
const t4: any = panel.startTurn();
t4.step(1);
t4.toolCall("c1", "read_blocks", { start: 0, end: 1 });
panel.finishTurn(t4, "已停止", "stopped");
assert(box(t4).open === false, "被中断的一轮同样折叠");

section("提案卡片不受折叠影响");
const t5: any = panel.startTurn();
t5.step(1);
const edit: EditProposal = {
  id: "e1",
  kind: "replace",
  blockId: 1,
  blockText: "原文",
  find: "原文",
  replacement: "新文",
  reason: "更准确",
};
t5.addEdit(edit, "pending");
panel.finishTurn(t5, "完成 · 1 处改动待审阅");
assert(box(t5).open === false, "轨迹已折叠");
assert(
  t5.root.querySelector(".edit-card") !== null,
  "提案卡片仍然可见——折叠的只是过程，不是产出",
);

section("卡片 <-> 正文 双向高亮");
const t6: any = panel.startTurn();
t6.step(1);
const editH: EditProposal = {
  id: "eh1",
  kind: "replace",
  blockId: 4,
  blockText: "原文",
  find: "原文",
  replacement: "新文",
  reason: "演示联动",
};
const cardH = t6.addEdit(editH, "pending") as HTMLElement;
// 真实流程里 main.ts 收到 'edit' 事件时会调用 registerProposal，
// 它是 setEditHighlight/setEditState 能找到卡片所属 Turn 的必要前置动作
panel.registerProposal("eh1", t6);

hoverEvents.length = 0;
cardH.dispatchEvent(new dom.window.MouseEvent("mouseenter"));
assert(
  hoverEvents.length === 1 &&
    hoverEvents[0][0] === "eh1" &&
    hoverEvents[0][1] === true,
  "悬停卡片触发 onEditHover(id, true)——这是卡片->正文那一半",
);
cardH.dispatchEvent(new dom.window.MouseEvent("mouseleave"));
assert(
  hoverEvents.length === 2 && hoverEvents[1][1] === false,
  "移开时触发 onEditHover(id, false)",
);

panel.setEditHighlight("eh1", true);
assert(
  cardH.classList.contains("linked"),
  "正文->卡片：外部点亮时卡片带上 linked 类",
);
panel.setEditHighlight("eh1", false);
assert(!cardH.classList.contains("linked"), "熄灭时 linked 类被摘掉");

section("高亮不被审阅状态切换冲掉");
panel.setEditHighlight("eh1", true);
panel.setEditState("eh1", "accepted");
assert(
  cardH.classList.contains("linked"),
  "状态切换到 accepted 时，仍处于悬停中的 linked 类不能被顺带清掉",
);
assert(cardH.classList.contains("accepted"), "状态类本身也确实切换了");
panel.setEditHighlight("eh1", false);
assert(!cardH.classList.contains("linked"), "之后正常熄灭仍然有效");

section("提出修改聚合成一行，不再逐条铺开");
const t7: any = panel.startTurn();
t7.step(1);
const traceRows = (): HTMLElement[] =>
  [...t7.root.querySelectorAll(".trace-item")] as HTMLElement[];

t7.toolCall("p1", "propose_replace", { block_id: 0 });
t7.toolResult("p1", "propose_replace", true, "建议修改 #0 (paragraph)");
assert(traceRows().length === 1, "第一条 propose_replace 成功后只新增 1 行");
assert(
  traceRows()[0].querySelector(".tool-result")?.textContent === "1 处",
  "聚合行显示已提出 1 处",
);

t7.toolCall("p2", "propose_insert", { after_block_id: 0 });
t7.toolResult("p2", "propose_insert", true, "已插入");
t7.toolCall("p3", "propose_delete", { block_id: 2 });
t7.toolResult("p3", "propose_delete", true, "已删除");
assert(
  traceRows().length === 1,
  "再成功 2 条（哪怕是 insert/delete 不同子类型）仍然是同一行，不新增行",
);
assert(
  traceRows()[0].querySelector(".tool-result")?.textContent === "3 处",
  "聚合行计数累加到 3 处",
);

t7.toolCall("p4", "propose_replace", { block_id: 5 });
t7.toolResult("p4", "propose_replace", false, "块 5 中找不到 find 片段");
assert(
  traceRows().length === 2,
  "失败的那条不会被聚合吞掉——它是唯一能看到失败原因的地方，必须单独成行",
);
const failRow = traceRows()[1];
assert(failRow.classList.contains("fail"), "失败行标记为 fail");
assert(
  failRow.querySelector(".tool-result")?.textContent ===
    "块 5 中找不到 find 片段",
  "失败原因原样展示，不能被摘要掉",
);
assert(
  traceRows()[0].querySelector(".tool-result")?.textContent === "3 处",
  "聚合行的成功计数不受这条失败影响",
);

t7.toolCall("r1", "read_blocks", { start: 0, end: 3 });
t7.toolResult("r1", "read_blocks", true, "读到 4 块");
assert(traceRows().length === 3, "非 propose_* 的工具调用照常各起一行");

section("终态卡片不可回滚，收起来省地方");
const t9: any = panel.startTurn();
t9.step(1);
const editC: EditProposal = {
  id: "ec1",
  kind: "replace",
  blockId: 3,
  blockText: "原文",
  find: "原文",
  replacement: "新文",
  reason: "演示收起",
};
const cardC = t9.addEdit(editC, "pending") as HTMLDetailsElement;
panel.registerProposal("ec1", t9);
assert(cardC.open === true, "待审阅时默认展开——用户还要看理由和 diff 做决定");
panel.setEditState("ec1", "accepted");
assert(
  cardC.open === false,
  '一旦采纳（这里的操作不可回滚），卡片自动收起，跟"参考来源"一个模式',
);
panel.setEditState("ec1", "rejected");
assert(cardC.open === false, "拒绝同样是终态，收起状态保持");

const editU: EditProposal = {
  id: "eu1",
  kind: "delete",
  blockId: 5,
  blockText: "待删原文",
  replacement: "",
  reason: "演示无法定位",
};
const cardU = t9.addEdit(editU, "unresolved") as HTMLDetailsElement;
assert(cardU.open === true, "无法定位时仍需要用户看清内容去手动处理，保持展开");

section('运行状态带上耗时后缀，回答"到底卡在哪"');
const t8: any = panel.startTurn();
(t8 as any).stepStartedAt = Date.now() - 5000; // 伪造"已经跑了 5 秒"
t8.setStatus("running", "第 1 步 · 推理中");
const statusText = (): string =>
  (t8.root.querySelector(".turn-status") as HTMLElement).textContent ?? "";
assert(
  statusText() === "第 1 步 · 推理中 · 5.0s",
  `运行超过 1 秒后状态栏带上耗时后缀，且分隔符两侧都有空格（实得「${statusText()}」）`,
);
t8.setStatus("done", "完成");
assert(!statusText().includes("s"), "结束后不再显示耗时后缀，只剩最终状态文案");

console.log(failures === 0 ? "\n所有断言通过 ✓" : `\n${failures} 个断言失败 ✗`);
process.exit(failures === 0 ? 0 : 1);
