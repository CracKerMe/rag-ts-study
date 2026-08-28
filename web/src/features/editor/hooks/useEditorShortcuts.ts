import { useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/core';
import type { ReviewLayerHandle } from '@/features/editor/components/ReviewLayer';
import type { SelectionBubbleHandle } from '@/features/editor/components/SelectionBubble';
import { currentCompletion } from '@/features/editor/extensions/ai-completion';
import { confirmOpen } from '@/components/overlays/ConfirmHost';
import { isModKey } from '@/lib/dom';

export interface EditorShortcutDeps {
  editor: Editor | null;
  editorRef: React.RefObject<HTMLDivElement | null>;
  bubbleRef: React.RefObject<SelectionBubbleHandle | null>;
  reviewRef: React.RefObject<ReviewLayerHandle | null>;
  agentInputRef: React.RefObject<HTMLTextAreaElement | null>;
  /** 有模态框开着时整套快捷键让位，避免和弹窗内的按键抢 */
  modalOpen: () => boolean;
  paletteOpen: () => boolean;
  openPalette: () => void;
  togglePalette: () => void;
  closePalette: () => void;
  toggleAgentRail: () => void;
  cancelCompletion: () => void;
  triggerCompletion: () => void;
  regenerateCompletion: () => void;
  agentRunning: () => boolean;
  stopAgent: () => void;
}

/**
 * 全局键鼠：⌘K 面板、⌘\ 侧栏、⌥⇧↑↓ 审阅导航、⌘↩ / ⌘⌫ 采纳拒绝、⌘J 聚焦输入框、
 * Esc 逐层退出，以及空段落里打 `/` 唤起面板、点空白处收浮层。
 *
 * Esc 刻意分层：面板 -> 续写幽灵文字 -> 浮层 -> 中断 Agent。一次只退一层，
 * 用户按 Esc 想撤掉的永远是「最上面那个」，而不是一口气全清掉。
 */
export function useEditorShortcuts(deps: EditorShortcutDeps): void {
  const ref = useRef(deps);
  ref.current = deps;
  const { editor } = deps;

  useEffect(() => {
    if (!editor) return;

    function onKeyDown(e: KeyboardEvent): void {
      const d = ref.current;
      if (confirmOpen() || d.modalOpen()) return;

      if (isModKey(e) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        d.togglePalette();
        return;
      }
      if (isModKey(e) && e.key === '\\') {
        e.preventDefault();
        d.toggleAgentRail();
        return;
      }
      if (e.altKey && e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        if ((d.reviewRef.current?.count ?? 0) > 0) {
          e.preventDefault();
          d.reviewRef.current?.stepBy(e.key === 'ArrowDown' ? 1 : -1);
        }
        return;
      }
      if (isModKey(e) && e.key === 'Enter') {
        if ((d.reviewRef.current?.count ?? 0) > 0) {
          e.preventDefault();
          d.reviewRef.current?.acceptFocusedOrJump();
        }
        return;
      }
      if (isModKey(e) && (e.key === 'Backspace' || e.key === 'Delete')) {
        if ((d.reviewRef.current?.count ?? 0) > 0) {
          e.preventDefault();
          d.reviewRef.current?.rejectFocusedOrJump();
        }
        return;
      }
      if (isModKey(e) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        d.agentInputRef.current?.focus();
        return;
      }
      // ⌥\：立即触发一次续写，不必等停手；⌥]：丢掉当前这条，换一个
      if (e.altKey && !isModKey(e) && e.key === '\\') {
        e.preventDefault();
        d.triggerCompletion();
        return;
      }
      if (e.altKey && !isModKey(e) && e.key === ']') {
        e.preventDefault();
        d.regenerateCompletion();
        return;
      }
      if (e.key !== 'Escape') return;

      if (d.paletteOpen()) {
        d.closePalette();
        return;
      }
      if (d.editor && currentCompletion(d.editor)) {
        d.cancelCompletion();
        d.editor.commands.clearCompletion();
        return;
      }
      if (!d.bubbleRef.current?.hidden || d.reviewRef.current?.popoverOpen) {
        d.bubbleRef.current?.hide();
        d.reviewRef.current?.hide();
        return;
      }
      if (d.agentRunning()) d.stopAgent();
    }

    function onMouseDown(e: MouseEvent): void {
      const d = ref.current;
      const target = e.target as Node;
      if (d.bubbleRef.current?.contains(target) || d.reviewRef.current?.contains(target)) return;
      if (d.editorRef.current?.contains(target)) return;
      d.bubbleRef.current?.hide();
      d.reviewRef.current?.hide();
    }

    // 空段落里打 `/` 唤起面板；段落里已经有字就当普通斜杠
    function onSlashKey(e: KeyboardEvent): void {
      if (e.key !== '/') return;
      const { $from, empty } = editor!.state.selection;
      if (!empty) return;
      if ($from.parent.type.name !== 'paragraph' || $from.parent.textContent.length > 0) return;
      e.preventDefault();
      ref.current.openPalette();
    }

    const editorEl = ref.current.editorRef.current;
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    editorEl?.addEventListener('keydown', onSlashKey);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
      editorEl?.removeEventListener('keydown', onSlashKey);
    };
  }, [editor]);
}
