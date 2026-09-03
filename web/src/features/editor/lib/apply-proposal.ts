import type { Editor } from '@tiptap/core';
import type { EditProposal } from '@/types/agent';
import { resolveProposal } from '@/features/editor/lib/blocks';
import { renderBlock, renderInline } from '@/lib/markdown';

/**
 * 把 Agent 的一条编辑提案落成编辑器里可审阅的建议（diff 装饰）。
 *
 * 定位不到目标——文档在提案产出后又被改动过——时返回 null，调用方据此把这条标成
 * 「无法定位」。宁可标记失败也绝不猜位置乱改：改错地方比不改更糟。
 *
 * @returns 落地成功返回建议 id（`sug-<提案 id>`），失败返回 null
 */
export function applyProposal(editor: Editor, edit: EditProposal): string | null {
  const target = resolveProposal(editor, edit);
  if (!target) return null;

  const isBlock = target.block_level;
  const render = (text: string): string => (isBlock ? renderBlock(text) : renderInline(text));

  const id = `sug-${edit.id}`;
  const ok = editor.commands.proposeEdit({
    id,
    kind: edit.kind,
    from: target.from,
    to: target.to,
    html: edit.kind === 'delete' ? '' : render(edit.replacement),
    block: isBlock,
    reason: edit.reason,
    origin: 'agent',
    extraVariantsHtml:
      edit.kind === 'replace' && edit.variants && edit.variants.length > 0
        ? edit.variants.map(render)
        : undefined,
    // ref 只在产出提案的那一轮内有意义，正文角标要长期存着，所以不带进 citation mark
    sources: edit.sources?.map((s) => ({
      docId: s.docId,
      filename: s.filename,
      chunkIndex: s.chunkIndex,
      snippet: s.snippet,
    })),
  });
  return ok ? id : null;
}
