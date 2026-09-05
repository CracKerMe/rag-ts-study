import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

/**
 * 文末永远留一个空段落。
 *
 * 文档最后一个块是表格 / 图片 / 代码块 / 分割线时，光标没有落点，
 * 想在它后面继续写只能靠 Gapcursor + Enter —— 基本没人知道这个操作。
 * Word / Notion / Docs 都保证「文末总能接着打字」，这里补上同样的行为。
 *
 * Tiptap v2 官方没有这个扩展（v3 才有），所以自己实现：一个 appendTransaction，
 * 发现末块不是段落就补一个。刻意用 appendTransaction 而不是 NodeView：
 * 补出来的段落是真实文档节点，导出 / 保存 / 统计都自然一致。
 */
const trailingNodeKey = new PluginKey('trailingNode');

/** 这些节点后面必须有个可落笔的段落 */
const NEEDS_TRAILING = new Set(['table', 'codeBlock', 'image', 'horizontalRule', 'blockquote']);

export const TrailingNode = Extension.create({
  name: 'trailingNode',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: trailingNodeKey,
        appendTransaction: (_transactions, _oldState, newState) => {
          const { doc, tr, schema } = newState;
          const last = doc.lastChild;
          if (!last || !NEEDS_TRAILING.has(last.type.name)) return null;
          const paragraph = schema.nodes.paragraph;
          if (!paragraph) return null;
          // 不进撤销栈：这是编辑器替用户补的结构，不该占掉一次 ⌘Z
          return tr.insert(doc.content.size, paragraph.create()).setMeta('addToHistory', false);
        },
      }),
    ];
  },
});
