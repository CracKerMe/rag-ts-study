import { getHTMLFromFragment, type Editor } from "@tiptap/core";
import { Transform } from "@tiptap/pm/transform";
import { listSuggestions } from "@/features/editor/extensions/ai-suggestion";

/**
 * 剥掉所有「待审提案插入的新文本」，还原成用户实际认可过的文档。
 *
 * propose_replace/insert 落地时是把新文本作为真实文档内容插入（原文原地保留，
 * 红/绿只是 Decoration），所以 `editor.getHTML()` 在有未审提案时天然带着新旧两份文本。
 * autosave 如果直接存这份 HTML，未采纳的提案就会被永久固化进正文——刷新后装饰消失，
 * 重复的文字却留下来了，且再也无法采纳/拒绝。
 *
 * 这里在游离的 Transform 副本上删掉每条提案的新文范围（不碰实时编辑器状态，正文里的
 * diff 装饰照常显示），得到「相当于全部 reject」之后的干净 HTML 再存盘。删除区间与顺序
 * 直接照抄 rejectSuggestions 的实现：倒序删 [newFrom, newTo)，对 replace/insert/delete
 * 三种 kind 都成立——delete 的 newFrom === newTo，天然是 no-op。
 */
export function getCleanHTML(editor: Editor): string {
  const items = listSuggestions(editor);
  if (items.length === 0) return editor.getHTML();
  const tr = new Transform(editor.state.doc);
  for (const s of [...items].sort((a, b) => b.newFrom - a.newFrom)) {
    if (s.newTo > s.newFrom && s.newTo <= tr.doc.content.size) tr.delete(s.newFrom, s.newTo);
  }
  return getHTMLFromFragment(tr.doc.content, editor.schema);
}
