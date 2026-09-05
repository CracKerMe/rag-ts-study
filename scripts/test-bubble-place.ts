// 单测：选区浮窗定位（placeBubble）
// 这个函数以前藏在组件里，两个真实故障都出在它身上：
//   1. 浮窗比正文栏还宽时，夹「中心点」夹不住，两侧直接溢出正文栏；
//   2. 选区贴着正文栏顶边时算出来的 top 是负的，浮窗跑到工具栏上面。
const { placeBubble } = await import("../web/src/features/editor/lib/bubble-place.js");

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

const VIEWPORT = { width: 1440, height: 900 };
/** 典型的窄正文栏：开了大纲 + Agent 栏之后就是这个宽度 */
const PANE = { top: 120, bottom: 820, left: 420, right: 1020 };

section("常规：选区在正文栏中间");
{
  const r = placeBubble({ selTop: 400, selBottom: 420, centerX: 720 }, PANE, { width: 320, height: 40 }, VIEWPORT);
  assert(r.placement === "above", "空间够时浮窗放在选区上方");
  assert(r.top === 400 - 40 - 10, `top 贴着选区上沿留 10px 间隙（实际 ${r.top}）`);
  assert(r.left === 720 - 160, `left 以选区中点居中（实际 ${r.left}）`);
  assert(!r.offscreen, "锚点在可视区内");
}

section("浮窗比正文栏还宽：不许两侧溢出");
{
  const width = 900; // 正文栏只有 600
  const r = placeBubble({ selTop: 400, selBottom: 420, centerX: 720 }, PANE, { width, height: 40 }, VIEWPORT);
  assert(r.left >= PANE.left, `左边不越出正文栏（left=${r.left}，pane.left=${PANE.left}）`);
  assert(r.left >= 0, "左边不越出视口");
}

section("正常宽度：贴左/贴右的选区都要夹回栏内");
{
  const left = placeBubble({ selTop: 400, selBottom: 420, centerX: PANE.left + 4 }, PANE, { width: 320, height: 40 }, VIEWPORT);
  assert(left.left >= PANE.left, `选区贴左边时不越出左侧（left=${left.left}）`);
  const right = placeBubble({ selTop: 400, selBottom: 420, centerX: PANE.right - 4 }, PANE, { width: 320, height: 40 }, VIEWPORT);
  assert(right.left + 320 <= PANE.right, `选区贴右边时不越出右侧（right=${right.left + 320}，pane.right=${PANE.right}）`);
}

section("上方放不下：翻到选区下方");
{
  const r = placeBubble({ selTop: PANE.top + 6, selBottom: PANE.top + 26, centerX: 720 }, PANE, { width: 320, height: 40 }, VIEWPORT);
  assert(r.placement === "below", "选区贴着正文栏顶边时改放下方");
  assert(r.top >= PANE.top, `top 不越到正文栏上方（实际 ${r.top}）`);
  assert(r.top >= PANE.top + 26, "确实在选区下沿之下");
}

section("上下都放不下：夹进可视区，不许溢出");
{
  const tall = { width: 320, height: 760 }; // 比正文栏可视高度还高
  const r = placeBubble({ selTop: 400, selBottom: 420, centerX: 720 }, PANE, tall, VIEWPORT);
  assert(r.top >= PANE.top, `top 被夹在正文栏内（实际 ${r.top}）`);
  assert(r.top <= PANE.bottom, "top 不越到正文栏下方");
}

section("正文栏被视口裁掉：按交集算");
{
  // 正文栏底边超出视口 300px，浮窗不能落到视口外
  const overflowing = { top: 120, bottom: 1200, left: 420, right: 1020 };
  const r = placeBubble({ selTop: 880, selBottom: 895, centerX: 720 }, overflowing, { width: 320, height: 40 }, VIEWPORT);
  assert(r.top + 40 <= VIEWPORT.height, `浮窗整体在视口内（bottom=${r.top + 40}，viewport=${VIEWPORT.height}）`);
}

section("锚点滚出可视区：报 offscreen 让调用方收起浮窗");
{
  const above = placeBubble({ selTop: -200, selBottom: -180, centerX: 720 }, PANE, { width: 320, height: 40 }, VIEWPORT);
  assert(above.offscreen, "选区滚到视口上方时 offscreen=true");
  const below = placeBubble({ selTop: 1400, selBottom: 1420, centerX: 720 }, PANE, { width: 320, height: 40 }, VIEWPORT);
  assert(below.offscreen, "选区滚到视口下方时 offscreen=true");
  const inside = placeBubble({ selTop: 400, selBottom: 420, centerX: 720 }, PANE, { width: 320, height: 40 }, VIEWPORT);
  assert(!inside.offscreen, "选区在可视区内时 offscreen=false");
}

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log("\n所有断言通过 ✓");
