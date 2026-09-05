import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';

/** 统计防抖：状态栏的字数不需要逐字跟手，但全文取词是 O(文档长度) 的 */
const DEBOUNCE_MS = 250;

/**
 * 字数。优先用 CharacterCount 扩展的缓存计数（O(1)）；
 * 扩展没挂上时退回按顶层块累加 —— 无论如何都不要再用 editor.getText()
 * 把整篇文档拼成一个大字符串，那是打字路径上最贵的一步。
 */
function countChars(editor: Editor): number {
  const cc = (editor.storage as { characterCount?: { characters?: () => number } }).characterCount;
  if (typeof cc?.characters === 'function') return cc.characters();
  let total = 0;
  editor.state.doc.forEach((node) => {
    total += node.textContent.trim().length;
  });
  return total;
}

/**
 * 状态栏的字数 / 块数。跟着 useEditorInstance 的 docRevision 走 ——
 * ProseMirror 的文档树在 React 之外变化，只能靠计数器感知。
 *
 * 这里必须防抖：以前每敲一个键就 editor.getText() 全文串接一次，
 * 长文档下这是打字路径上最贵的一步，而状态栏晚 250ms 更新没人看得出来。
 */
export function useDocStats(
  editor: Editor | null,
  revision: number,
): { words: number; blocks: number; refresh: () => void } {
  const [words, setWords] = useState(0);
  const [blocks, setBlocks] = useState(0);
  const editorRef = useRef(editor);
  editorRef.current = editor;

  function refresh(): void {
    const ed = editorRef.current;
    if (!ed) return;
    setWords(countChars(ed));
    setBlocks(ed.state.doc.childCount);
  }

  useEffect(() => {
    if (!editor) return;
    const timer = setTimeout(refresh, DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, revision]);

  return { words, blocks, refresh };
}
