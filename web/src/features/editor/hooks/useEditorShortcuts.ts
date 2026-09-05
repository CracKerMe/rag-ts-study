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
  /** 先试就地 AI 指令条；接不住（返回 false）时才回退到 ⌘⇧K 模态面板 */
  openInlineAsk: () => boolean;
  closePalette: () => void;
  toggleAgentRail: () => void;
  toggleOutline: () => void;
  openFind: () => void;
  findOpen: () => boolean;
  closeFind: () => void;
  cancelCompletion: () => void;
  triggerCompletion: () => void;
  regenerateCompletion: () => void;
  agentRunning: () => boolean;
  stopAgent: () => void;
  /** ⌘S：正文本来就在自动保存，这里只是把「立刻落盘 + 给个确认」显式化 */
  saveNow: () => void;
  /** ⌘K：焦点在正文里时是「插入/编辑链接」，与 Word / Docs / Notion 一致 */
  insertLink: () => void;
}

/**
 * 事件是不是发生在「正文之外的某个输入框」里（Agent 输入框、查找框、弹窗表单…）。
 *
 * 这套快捷键挂在 document 上，不做这个判断的话，在 Agent 输入框里按 ⌘⌫（macOS 的
 * 「删到行首」）会去拒绝一条 AI 建议，⌘↩ 会去采纳建议，⌘F 会打开正文查找——
 * 全都不是用户在那个输入框里想要的。
 */
function typingOutsideEditor(e: KeyboardEvent, editorEl: HTMLElement | null): boolean {
  const target = e.target as HTMLElement | null;
  if (!target || typeof target.closest !== 'function') return false;
  if (editorEl?.contains(target)) return false;
  return !!target.closest('input, textarea, select, [contenteditable="true"]');
}

/**
 * 全局键鼠：⌘K 链接 / ⌘⇧K AI 面板、⌘\ 侧栏、⌥⇧↑↓ 审阅导航、⌘↩ / ⌘⌫ 采纳拒绝、⌘J 聚焦输入框、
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
      // 输入法组字中：这一串按键属于候选词窗口，不属于我们。
      // 少了这一行，Esc 关候选词会变成关命令面板、拼音里带 `/` 会被抢去唤起 AI 指令条。
      if (e.isComposing || e.keyCode === 229) return;

      // 焦点在别的输入框里：只放行「切 Agent 栏」和 Esc，其余键还给那个输入框
      if (typingOutsideEditor(e, d.editorRef.current)) {
        if (isModKey(e) && e.key === '\\') {
          e.preventDefault();
          d.toggleAgentRail();
          return;
        }
        if (e.key !== 'Escape') return;
      }

      // ⌘K = 插入链接（跟所有主流编辑器一致）；AI 就地提问让位到 ⌘⇧K。
      // 焦点不在正文里时没有「给哪段文字加链接」可言，仍旧开命令面板。
      if (isModKey(e) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (d.editor?.isFocused) d.insertLink();
        else if (d.paletteOpen()) d.closePalette();
        else d.openPalette();
        return;
      }
      if (isModKey(e) && e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        // 有落点（选区/光标在正文里）就在原地展开输入框，视线不离开正文；
        // 接不住时才退回居中模态面板。
        if (d.paletteOpen()) d.closePalette();
        else if (d.bubbleRef.current?.askOpen) d.bubbleRef.current.hide();
        else if (!d.openInlineAsk()) d.openPalette();
        return;
      }
      if (isModKey(e) && e.key === '\\') {
        e.preventDefault();
        d.toggleAgentRail();
        return;
      }
      // ⌘S 拦下浏览器的「保存网页」：在编辑器里按它，用户想存的是正文
      if (isModKey(e) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        d.saveNow();
        return;
      }
      if (isModKey(e) && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        d.openFind();
        return;
      }
      if (isModKey(e) && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        d.toggleOutline();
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
      // 空段落里打 `/` 就地唤起 AI 指令条；段落里已经有字就当普通斜杠。
      // 挂在 document 上而不是编辑器 DOM 上：编辑器节点由 Tiptap 接管，
      // 用 editorRef.current 在 effect 里取一次会拿到 null，监听器压根装不上。
      if (e.key === '/' && d.editor?.isFocused) {
        const { $from, empty } = d.editor.state.selection;
        if (empty && $from.parent.type.name === 'paragraph' && $from.parent.textContent.length === 0) {
          e.preventDefault();
          if (!d.openInlineAsk()) d.openPalette();
        }
        return;
      }

      if (e.key !== 'Escape') return;

      if (d.paletteOpen()) {
        d.closePalette();
        return;
      }
      if (d.findOpen()) {
        d.closeFind();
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

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [editor]);
}
