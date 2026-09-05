// 单测：粘贴清洗（sanitizePastedHTML）
// 编辑器装了 TextStyle/FontFamily/FontSize/Color，外部 HTML 的行内样式会被照单全收，
// 所以「哪些留、哪些丢」必须钉死：语义留下，外观丢掉，内部复制原样放行。
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
const g: any = globalThis;
g.window = dom.window;
g.document = dom.window.document;
g.DOMParser = dom.window.DOMParser;
g.Node = dom.window.Node;
g.Element = dom.window.Element;

const { sanitizePastedHTML } = await import(
  "../web/src/features/editor/lib/paste-sanitize.js"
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

section("Word：行内外观样式全部丢掉，加粗斜体留下");
{
  const word = `<!--[if gte mso 9]><xml><w:WordDocument/></xml><![endif]-->
<style>p.MsoNormal{margin:0}</style>
<p class="MsoNormal" style="margin:0cm;line-height:107%;font-size:11.0pt;font-family:Calibri;color:#1F1F1F">
  <span style="font-size:11.0pt;font-family:Calibri;color:#FF0000">红色的 11pt 正文</span>
  <span style="font-weight:700;font-family:Calibri">加粗的部分</span>
  <span style="font-style:italic;background:yellow">斜体的部分</span><o:p></o:p>
</p>`;
  const out = sanitizePastedHTML(word);
  assert(!/font-family/i.test(out), "font-family 被丢掉");
  assert(!/font-size/i.test(out), "font-size 被丢掉");
  assert(!/color\s*:/i.test(out), "color 被丢掉");
  assert(!/background/i.test(out), "background 被丢掉");
  assert(!/line-height/i.test(out), "line-height 被丢掉");
  assert(!/MsoNormal/.test(out), "class=MsoNormal 被丢掉");
  assert(!/<style/i.test(out), "<style> 整块被丢掉");
  assert(!/WordDocument|<xml/i.test(out), "MSO 条件注释与 <xml> 被丢掉");
  assert(!/<o:p/i.test(out), "<o:p> 被丢掉");
  assert(/font-weight/.test(out), "font-weight 保留（Word 靠它表达加粗）");
  assert(/font-style/.test(out), "font-style 保留（Word 靠它表达斜体）");
  assert(out.includes("红色的 11pt 正文") && out.includes("加粗的部分"), "文字本身一个不少");
}

section("语义标签与链接保留");
{
  const html = `<h2 id="x" class="title">标题</h2><ul><li><strong>要点</strong></li></ul>` +
    `<a href="https://example.com" target="_blank" rel="noopener" style="color:blue">链接</a>` +
    `<table width="600"><tr><td colspan="2" bgcolor="#eee">格子</td></tr></table>`;
  const out = sanitizePastedHTML(html);
  assert(/<h2[^>]*>标题<\/h2>/.test(out), "h2 保留");
  assert(/<strong>要点<\/strong>/.test(out), "strong 保留");
  assert(/href="https:\/\/example\.com"/.test(out), "链接 href 保留");
  assert(!/target=|rel=/.test(out), "target / rel 被丢掉");
  assert(/colspan="2"/.test(out), "表格 colspan 保留");
  assert(!/bgcolor|width="600"|class="title"|id="x"/.test(out), "bgcolor / width / class / id 被丢掉");
}

section("剥空的 <span> 会被拆掉，不留空壳嵌套");
{
  const out = sanitizePastedHTML('<p><span style="font-family:Arial">纯文字</span></p>');
  assert(!/<span/.test(out), `属性剥光后的 span 被 unwrap（实际 ${out}）`);
  assert(out.includes("纯文字"), "文字保留");
}

section("编辑器内部复制：原样放行");
{
  const internal = '<p data-pm-slice="1 1 []"><span style="font-family:Songti SC;font-size:14pt">本文档自己的排版</span></p>';
  assert(sanitizePastedHTML(internal) === internal, "带 data-pm-slice 的内部复制不做任何清洗");
}

section("空输入不炸");
{
  assert(sanitizePastedHTML("") === "", "空字符串原样返回");
}

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log("\n所有断言通过 ✓");
