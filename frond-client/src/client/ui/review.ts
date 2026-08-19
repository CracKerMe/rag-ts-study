import type { Editor } from '@tiptap/core';
import { listSuggestions, suggestionAt, type Suggestion } from '../editor/ai-suggestion.js';
import { $, MOD, esc } from '../lib/dom.js';
import { confirmDialog } from './confirm.js';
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
  private barPos = $('#review-pos');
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

    $('#review-prev').addEventListener('click', () => this.stepBy(-1));
    $('#review-next').addEventListener('click', () => this.stepBy(1));
    $('#review-accept-all').addEventListener('click', () => void this.acceptAll());
    $('#review-reject-all').addEventListener('click', () => void this.rejectAll());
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

  /** Accept/Reject 浮窗是否展示中（Esc 逐层收起时需要知道） */
  get popoverOpen(): boolean {
    return !this.popover.hidden;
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
    if (this.cursor >= items.length) this.cursor = items.length - 1;

    if (!this.editor.isFocused) {
      this.updatePos(items.length, -1);
      this.hide();
      return;
    }
    const { from, to } = this.editor.state.selection;
    const target = suggestionAt(items, from, to);
    if (!target) {
      this.updatePos(items.length, -1);
      this.hide();
      return;
    }
    // 光标落在某处改动上时，把导航游标同步过去，
    // 否则点进第 5 处再按 › 会莫名其妙跳回第 2 处
    this.cursor = items.indexOf(target);
    this.updatePos(items.length, this.cursor);
    this.show(target);
  }

  /** 跳到第 n 个建议（用于底部导航条与 ⌘↩ 快捷键） */
  focusIndex(index: number): void {
    const items = this.items;
    if (items.length === 0) return;
    this.cursor = ((index % items.length) + items.length) % items.length;
    const target = items[this.cursor];
    this.updatePos(items.length, this.cursor);
    const pos = target.kind === 'delete' ? target.oldFrom : target.newFrom;
    this.editor.chain().focus().setTextSelection(Math.max(0, pos)).scrollIntoView().run();
    this.show(target);
  }

  focusSuggestion(id: string): void {
    const idx = this.items.findIndex((s) => s.id === id);
    if (idx >= 0) this.focusIndex(idx);
  }

  /** 在改动之间前后跳转（底部导航条与 ⇧⌥↑/↓ 共用） */
  stepBy(delta: number): void {
    this.focusIndex(this.cursor + delta);
  }

  /** 底部导航条上的「第 n / N」指示；index < 0 表示光标不在任何改动上 */
  private updatePos(total: number, index: number): void {
    this.barPos.textContent = index >= 0 ? `${index + 1}/${total}` : `–/${total}`;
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
    toast(remaining('已采纳', this.count), 'ok');
  }

  reject(): void {
    if (!this.activeId) return;
    const id = this.activeId;
    this.editor.commands.rejectSuggestion(id);
    this.onDecision?.(id, 'rejected');
    this.hide();
    this.refresh();
    toast(remaining('已拒绝，原文保留', this.count), 'ok');
  }

  /**
   * 光标不在任何建议上时，⌘↩ 先跳到当前游标处的改动，再按一次才真正采纳。
   * 处理完后自动前进到下一处 —— 连按 ⌘↩ 就能一路审完，不用手动找下一个。
   */
  acceptFocusedOrJump(): void {
    if (!this.activeId) return this.focusIndex(this.cursor);
    this.accept();
    this.advance();
  }

  rejectFocusedOrJump(): void {
    if (!this.activeId) return this.focusIndex(this.cursor);
    this.reject();
    this.advance();
  }

  /** 刚处理掉第 cursor 处后，同一个下标现在正是"下一处"，直接落上去 */
  private advance(): void {
    if (this.count === 0) return;
    this.focusIndex(this.cursor);
  }

  async acceptAll(): Promise<void> {
    const ids = this.items.map((s) => s.id);
    const n = ids.length;
    if (n === 0) return;
    const ok = await confirmDialog({
      title: `采纳全部 ${n} 处改动？`,
      body: `这 <b>${n}</b> 处 AI 建议将直接写入文档，原文被替换。此后只能用 ${MOD}Z 逐步撤销。`,
      okLabel: `采纳 ${n} 处`,
    });
    if (!ok) return;
    this.editor.commands.acceptAllSuggestions();
    ids.forEach((id) => this.onDecision?.(id, 'accepted'));
    this.hide();
    this.refresh();
    toast(`已采纳 ${n} 处改动`, 'ok');
  }

  async rejectAll(silent = false): Promise<void> {
    const ids = this.items.map((s) => s.id);
    const n = ids.length;
    if (n === 0) return;
    if (!silent) {
      const ok = await confirmDialog({
        title: `拒绝全部 ${n} 处改动？`,
        body: `这 <b>${n}</b> 处 AI 建议会被丢弃，文档恢复成 Agent 改动前的原文。`,
        okLabel: `拒绝 ${n} 处`,
        danger: true,
      });
      if (!ok) return;
    }
    this.editor.commands.rejectAllSuggestions();
    ids.forEach((id) => this.onDecision?.(id, 'rejected'));
    this.hide();
    this.refresh();
    if (!silent) toast(`已拒绝 ${n} 处改动`, 'ok');
  }
}

/** 单处处理完后顺带报一下还剩多少，省得用户回头去数底部导航条 */
function remaining(prefix: string, left: number): string {
  return left > 0 ? `${prefix} · 还剩 ${left} 处` : `${prefix} · 已全部审阅完`;
}
