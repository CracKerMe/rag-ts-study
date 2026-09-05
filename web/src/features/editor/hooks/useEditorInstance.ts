import type { Editor } from '@tiptap/core';
import { useEffect, useRef, useState } from 'react';
import { createEditor, type EditorHooks } from '@/features/editor/lib/editor-setup';

export interface EditorRevisions {
  /** 正文内容变了（onUpdate）。字数、大纲、页数、重新索引这类派生看它。 */
  docRevision: number;
  /** 光标/选区变了（onSelectionUpdate）。工具栏 active 态、选区浮窗看它。 */
  selRevision: number;
  /**
   * 任意事务（onTransaction），包括「只改装饰、不改文档」的那些 ——
   * AI 建议流式写入、后台校对、查找高亮都是靠 meta 事务推进的，
   * 审阅层和查找条只能盯这个计数器，否则改动来了界面不动。
   */
  txRevision: number;
}

/**
 * 把命令式的 Tiptap/ProseMirror Editor 接入 React：挂载一次、随组件卸载销毁，
 * 并 bump 计数器触发订阅它的组件重渲染。
 *
 * 这里**刻意拆成三个计数器**：以前只有一个 revision，三个回调都 bump 它，
 * 于是「敲一个字」会让工具栏、大纲、审阅层、查找条、所有弹窗一起重渲染，
 * 长文档下直接掉帧。拆开之后配合子组件的 React.memo，各派生 UI 只在
 * 自己真正关心的那类变化发生时才重算。
 */
export function useEditorInstance(hooks: EditorHooks): {
  editorRef: React.RefObject<HTMLDivElement | null>;
  editor: Editor | null;
} & EditorRevisions {
  const editorRef = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [docRevision, setDocRevision] = useState(0);
  const [selRevision, setSelRevision] = useState(0);
  const [txRevision, setTxRevision] = useState(0);
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;

  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const instance = createEditor(el, {
      onSelectionUpdate: () => {
        hooksRef.current.onSelectionUpdate();
        setSelRevision((r) => r + 1);
      },
      onTransaction: () => {
        hooksRef.current.onTransaction();
        setTxRevision((r) => r + 1);
      },
      onUpdate: () => {
        hooksRef.current.onUpdate();
        setDocRevision((r) => r + 1);
      },
      onBlur: (event) => hooksRef.current.onBlur(event),
    });
    setEditor(instance);
    return () => {
      instance.destroy();
      setEditor(null);
    };
    // 只在挂载时创建一次；hooks 通过 hooksRef 拿最新闭包，不需要重建编辑器
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { editorRef, editor, docRevision, selRevision, txRevision };
}
