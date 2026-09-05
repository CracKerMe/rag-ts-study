import { useCallback, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { getSelectionContext, type SelectionContext } from '@/features/editor/lib/selection-actions';
import { selectionInfo } from '@/features/editor/lib/blocks';

export interface CommandPaletteState {
  open: boolean;
  /** 同步可读的开合标记：全局键盘处理器与续写触发条件都在闭包里读它 */
  openRef: React.RefObject<boolean>;
  selectionText: string;
  selectionCtx: SelectionContext | null;
  show: () => void;
  hide: () => void;
}

/**
 * ⌘⇧K / 斜杠指令面板的开合。打开时把当前选区快照下来——
 * 面板一拿到焦点选区就没了，动作项需要知道用户原本选中的是什么。
 */
export function useCommandPalette(editor: Editor | null): CommandPaletteState {
  const [open, setOpen] = useState(false);
  const [selectionText, setSelectionText] = useState('');
  const [selectionCtx, setSelectionCtx] = useState<SelectionContext | null>(null);
  const openRef = useRef(false);
  openRef.current = open;

  const show = useCallback((): void => {
    if (!editor) return;
    setSelectionText(selectionInfo(editor)?.text ?? '');
    setSelectionCtx(getSelectionContext(editor));
    setOpen(true);
  }, [editor]);

  const hide = useCallback((): void => {
    setOpen(false);
    editor?.commands.focus();
  }, [editor]);

  return { open, openRef, selectionText, selectionCtx, show, hide };
}
