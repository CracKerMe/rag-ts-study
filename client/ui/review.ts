import type { Editor } from '@tiptap/core';
import { listSuggestions, suggestionAt, type Suggestion } from '../editor/ai-suggestion.js';
import { $, esc } from '../lib/dom.js';
import { toast } from './toast.js';

const KIND_LABEL: Record<Suggestion['kind'], string> = {
  replace: '修改',
  insert: '新增',
  delete: '删除',
};

/**
 * 审阅层：编辑器内的 Accept/Reject 浮窗 + 底部「N 处待审阅」导航条。
 *
 * 这是 Agent First 的把关环节——Agent 只能提出改动，任何一处生效都要经过这里。
 */
export class ReviewLayer {
  private popover = $('#decision');
  private popKind = $('#decision-kind');
  private popReason = $('#decision-reason');
  private popMeta = $('#decision-meta');
  private bar = $('#review-bar');
  private barCount = $('#review-count');
  private activeId: string | null = null;
  private cursor = 0;
  private onChange?: (items: Suggestion[]) => void;
  private onDecision?: (suggestionId: string, state: 'accepted' | 'rejected') => void;

  constructor(
    private editor: Editor,
    private bounds: () => DOMRect,
  ) {
    $('#decision-accept').addEventListener('click', () => this.accept());
    $('#decision-reject').addEventListener('click', () => this.reject());
    $('#decision-close').addEventListener('click', () => this.hide());
    this.popover.addEventListener('mousedown', (e) => e.preventDefault());

    $('#review-prev').addEventListener('click', () => this.step(-1));
    $('#review-next').addEventListener('click', () => this.step(1));
    $('#review-accept-all').addEventListener('click', () => this.acceptAll());
    $('#review-reject-all').addEventListener('click', () => this.rejectAll());
  }

  setOnChange(fn: (items: Suggestion[]) => void): void {
    this.onChange = fn;
  }

  /**
   * 审阅结果回调。onChange 只报告「剩余多少条」，无法区分采纳还是拒绝，
   * 右侧 Agent 面板的卡片状态必须靠这个回调回写，否则会一直停在「待审阅」。
   */
  setOnDecision(fn: (suggestionId: string, state: 'accepted' | 'rejected') => void): void {
    this.onDecision = fn;
  }

  get items(): Suggestion[] {
    return listSuggestions(this.editor);
  }

  get count(): number {
    return this.items.length;
  }

  contains(node: Node): boolean {
    return !this.popover.hidden && this.popover.contains(node);
  }

  /** 每次事务后调用：同步浮窗位置与底部导航条 */
  refresh(): void {
    const items = this.items;
    this.onChange?.(items);

    if (items.length === 0) {
      this.bar.hidden = true;
      this.hide();
      return;
    }
    this.bar.hidden = false;
    this.barCount.textContent = String(items.length);

    if (!this.editor.isFocused) {
      this.hide();
      return;
    }
    const { from, to } = this.editor.state.selection;
    const target = suggestionAt(items, from, to);
    if (!target) {
      this.hide();
      return;
    }
    this.show(target);
  }

  /** 跳到第 n 个建议（用于底部导航条与 ⌘↩ 快捷键） */
  focusIndex(index: number): void {
    const items = this.items;
    if (items.length === 0) return;
    this.cursor = ((index % items.length) + items.length) % items.length;
    const target = items[this.cursor];
    const pos = target.kind === 'delete' ? target.oldFrom : target.newFrom;
    this.editor.chain().focus().setTextSelection(Math.max(0, pos)).scrollIntoView().run();
    this.show(target);
  }

  focusSuggestion(id: string): void {
    const idx = this.items.findIndex((s) => s.id === id);
    if (idx >= 0) this.focusIndex(idx);
  }

  private step(delta: number): void {
    this.focusIndex(this.cursor + delta);
  }

  private show(target: Suggestion): void {
    this.activeId = target.id;
    this.popKind.textContent = KIND_LABEL[target.kind];
    this.popKind.className = `kind ${target.kind}`;
    this.popReason.textContent = target.reason || '';
    this.popReason.hidden = !target.reason;
    this.popMeta.innerHTML =
      target.kind === 'insert'
        ? `新增 ${target.replacement.length} 字`
        : target.kind === 'delete'
          ? `删除 ${target.original.length} 字`
          : `${esc(String(target.original.length))} → ${esc(String(target.replacement.length))} 字`;

    try {
      const anchor = target.kind === 'delete' ? target.oldFrom : target.newFrom;
      const clamped = Math.max(0, Math.min(anchor, this.editor.state.doc.content.size - 1));
      const rect = this.editor.view.coordsAtPos(clamped);
      this.popover.hidden = false;
      const width = this.popover.offsetWidth || 300;
      const b = this.bounds();
      const minLeft = b.left + 8;
      const maxLeft = b.right - width - 8;
      let left = rect.left - width / 2;
      left = maxLeft >= minLeft ? Math.max(minLeft, Math.min(maxLeft, left)) : minLeft;
      let top = rect.bottom + 10;
      if (top + 70 > window.innerHeight) top = Math.max(8, rect.top - 62);
      this.popover.style.left = `${left}px`;
      this.popover.style.top = `${top}px`;
    } catch {
      this.hide();
    }
  }

  hide(): void {
    this.popover.hidden = true;
    this.activeId = null;
  }

  accept(): void {
    if (!this.activeId) return;
    const id = this.activeId;
    this.editor.commands.acceptSuggestion(id);
    this.onDecision?.(id, 'accepted');
    this.hide();
    this.refresh();
    toast('已采纳', 'ok');
  }

  reject(): void {
    if (!this.activeId) return;
    const id = this.activeId;
    this.editor.commands.rejectSuggestion(id);
    this.onDecision?.(id, 'rejected');
    this.hide();
    this.refresh();
    toast('已拒绝，原文保留', 'ok');
  }

  /** 光标不在任何建议上时，⌘↩ 先跳到第一处，再按一次才真正采纳 */
  acceptFocusedOrJump(): void {
    if (this.activeId) this.accept();
    else this.focusIndex(this.cursor);
  }

  rejectFocusedOrJump(): void {
    if (this.activeId) this.reject();
    else this.focusIndex(this.cursor);
  }

  acceptAll(): void {
    const ids = this.items.map((s) => s.id);
    const n = ids.length;
    if (n === 0) return;
    if (!confirm(`采纳全部 ${n} 处 AI 改动？`)) return;
    this.editor.commands.acceptAllSuggestions();
    ids.forEach((id) => this.onDecision?.(id, 'accepted'));
    this.hide();
    this.refresh();
    toast(`已采纳 ${n} 处改动`, 'ok');
  }

  rejectAll(silent = false): void {
    const ids = this.items.map((s) => s.id);
    const n = ids.length;
    if (n === 0) return;
    if (!silent && !confirm(`拒绝全部 ${n} 处 AI 改动？文档将恢复原文。`)) return;
    this.editor.commands.rejectAllSuggestions();
    ids.forEach((id) => this.onDecision?.(id, 'rejected'));
    this.hide();
    this.refresh();
    if (!silent) toast(`已拒绝 ${n} 处改动`, 'ok');
  }
}
