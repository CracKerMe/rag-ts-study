import type { Editor } from '@tiptap/core';
import { $, $$ } from '../lib/dom.js';

export interface BubbleHooks {
  /** 点击「Ask AI」——打开 ⌘K 面板 */
  onAsk: () => void;
  /** 点击快捷动作 */
  onQuickAction: (prompt: string) => void;
}

/** 选区快捷动作 -> 落给 Agent 的自然语言指令 */
const QUICK_PROMPTS: Record<string, string> = {
  polish: '润色我选中的这段文字，保持原意不变，优化措辞与流畅度。',
  expand: '扩写我选中的这段文字，先检索知识库补充可靠细节，再提出修改建议。',
  shorten: '精简我选中的这段文字，去掉冗余，保留核心信息。',
  translate: '把我选中的这段文字翻译成地道的英文。',
  fix: '修正我选中的这段文字中的错别字、语法、标点问题，不改变原意。',
};

/**
 * 选区浮动条。
 *
 * 改造后它不再是「一堆动作按钮」，而是以 Ask AI 为主入口、快捷动作为辅：
 * 自然语言优先，预设动作只是高频指令的快捷方式。
 */
export class SelectionBubble {
  private root = $('#bubble');

  constructor(
    private editor: Editor,
    private bounds: () => DOMRect,
    hooks: BubbleHooks,
  ) {
    $('#bubble-ask').addEventListener('click', () => {
      this.hide();
      hooks.onAsk();
    });
    $$<HTMLButtonElement>('button[data-quick]', this.root).forEach((btn) => {
      btn.addEventListener('click', () => {
        const prompt = QUICK_PROMPTS[btn.dataset.quick ?? ''];
        if (!prompt) return;
        this.hide();
        hooks.onQuickAction(prompt);
      });
    });
    // 点击浮动条不应让编辑器失焦，否则选区会丢
    this.root.addEventListener('mousedown', (e) => e.preventDefault());
  }

  contains(node: Node): boolean {
    return !this.root.hidden && this.root.contains(node);
  }

  get hidden(): boolean {
    return this.root.hidden;
  }

  hide(): void {
    this.root.hidden = true;
  }

  /** 有非空选区时贴着选区上沿显示，并 clamp 在编辑器面板内 */
  refresh(suppress: boolean): void {
    if (suppress) return this.hide();
    const { from, to, empty } = this.editor.state.selection;
    if (empty || !this.editor.state.doc.textBetween(from, to, '\n').trim()) return this.hide();

    let start: { top: number; bottom: number; left: number };
    let end: { top: number; bottom: number; left: number };
    try {
      start = this.editor.view.coordsAtPos(from);
      end = this.editor.view.coordsAtPos(to);
    } catch {
      return this.hide();
    }

    this.root.hidden = false;
    const rect = this.root.getBoundingClientRect();
    const b = this.bounds();
    const half = rect.width / 2;
    let left = (start.left + end.left) / 2;
    let top = start.top - rect.height - 10;
    if (top < 8) top = Math.max(start.bottom, end.bottom) + 10;

    const minLeft = b.left + half + 8;
    const maxLeft = b.right - half - 8;
    left = maxLeft >= minLeft ? Math.max(minLeft, Math.min(maxLeft, left)) : b.left + b.width / 2;
    this.root.style.left = `${left}px`;
    this.root.style.top = `${top}px`;
  }
}
