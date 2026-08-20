import type { Editor } from '@tiptap/core';
import { useEffect, useRef, useState } from 'react';
import { createEditor, type EditorHooks } from '@/features/editor/lib/editor-setup';

/**
 * 把命令式的 Tiptap/ProseMirror Editor 接入 React：挂载一次、随组件卸载销毁，
 * 并在 transaction/selectionUpdate/update 时 bump 一个 revision 计数器触发重渲染，
 * 好让工具栏按钮的 active 态、统计数字等派生 UI 能照常刷新。
 *
 * ProseMirror 本身是一棵独立于 React 的可变状态树——用 ref 持有真实实例、
 * 用 revision 驱动订阅它的组件重渲染，是 React 官方文档推荐的「集成外部命令式系统」模式，
 * 而不是把每一次按键都同步进 useState。
 */
export function useEditorInstance(hooks: EditorHooks): {
  editorRef: React.RefObject<HTMLDivElement | null>;
  editor: Editor | null;
  revision: number;
} {
  const editorRef = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [revision, setRevision] = useState(0);
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;

  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const instance = createEditor(el, {
      onSelectionUpdate: () => {
        hooksRef.current.onSelectionUpdate();
        setRevision((r) => r + 1);
      },
      onTransaction: () => {
        hooksRef.current.onTransaction();
        setRevision((r) => r + 1);
      },
      onUpdate: () => {
        hooksRef.current.onUpdate();
        setRevision((r) => r + 1);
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

  return { editorRef, editor, revision };
}
