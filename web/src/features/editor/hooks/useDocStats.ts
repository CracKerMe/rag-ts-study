import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/core';

/**
 * 状态栏的字数 / 块数。跟着 useEditorInstance 的 revision 走 ——
 * ProseMirror 的文档树在 React 之外变化，只能靠 revision 这个计数器感知。
 */
export function useDocStats(
  editor: Editor | null,
  revision: number,
): { words: number; blocks: number; refresh: () => void } {
  const [words, setWords] = useState(0);
  const [blocks, setBlocks] = useState(0);

  function refresh(): void {
    if (!editor) return;
    setWords(editor.getText().trim().length);
    setBlocks(editor.state.doc.childCount);
  }

  useEffect(refresh, [editor, revision]);

  return { words, blocks, refresh };
}
