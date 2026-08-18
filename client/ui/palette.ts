import { $, MOD, esc } from '../lib/dom.js';

export interface PaletteCommand {
  id: string;
  label: string;
  hint: string;
  /** 需要选区才可用 */
  needsSelection?: boolean;
  /** 落给 Agent 的自然语言指令；缺省时使用用户输入 */
  prompt?: string;
  mode?: 'ask' | 'agent';
}

/** 预置指令：把常见意图变成一次点击，其余交给自由输入 */
export const COMMANDS: PaletteCommand[] = [
  { id: 'polish', label: '润色选中内容', hint: '保持原意，优化措辞与句式', needsSelection: true, prompt: '润色我选中的这段文字，保持原意不变，优化措辞、句式与流畅度。' },
  { id: 'expand', label: '扩写选中内容', hint: '结合知识库补充细节与论证', needsSelection: true, prompt: '扩写我选中的这段文字，先检索知识库补充可靠细节与论证，再给出修改建议。' },
  { id: 'shorten', label: '精简选中内容', hint: '压缩冗余，保留核心结论', needsSelection: true, prompt: '精简我选中的这段文字，去掉冗余表达，保留核心信息与结论。' },
  { id: 'translate', label: '翻译成英文', hint: '选中内容译为地道英文', needsSelection: true, prompt: '把我选中的这段文字翻译成地道的英文。' },
  { id: 'fix', label: '全文纠错', hint: '扫描错别字、语法与标点', prompt: '通读全文，逐块检查错别字、语病、标点与数字单位问题，对每一处问题分别提出最小改动的修改建议。' },
  { id: 'consistency', label: '对齐知识库口径', hint: '检索既往文档核对术语与事实', prompt: '通读全文，用知识库检索核对其中的术语、数据与事实口径，找出与既往资料不一致的地方并逐处提出修改建议。' },
  { id: 'outline', label: '优化结构', hint: '补小标题、调整段落顺序', prompt: '分析全文结构，指出层次不清或缺少小标题的地方，并提出具体的插入/改写建议。' },
  { id: 'summary', label: '生成摘要并插入开头', hint: '在文首插入 TL;DR', prompt: '通读全文后写一段 3–5 句的摘要，作为新段落插入到文档最前面。' },
  { id: 'ask', label: '就本文提问', hint: '只读模式，不改文档', mode: 'ask' },
];

export interface PaletteResult {
  prompt: string;
  mode: 'ask' | 'agent';
}

/**
 * ⌘K 指令面板：AI Native 编辑器的主入口。
 * 有选区时自动带上选区上下文，输入自然语言直接交给 Agent。
 */
export class Palette {
  private root = $('#palette');
  private input = $('#palette-input') as HTMLInputElement;
  private list = $('#palette-list');
  private ctx = $('#palette-ctx');
  private filtered: PaletteCommand[] = [];
  private active = 0;
  private hasSelection = false;
  private onSubmit: (result: PaletteResult) => void = () => {};
  private onClose: () => void = () => {};

  constructor() {
    this.input.addEventListener('input', () => this.render());
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.root.addEventListener('mousedown', (e) => {
      if (e.target === this.root) this.close();
    });
  }

  get open(): boolean {
    return !this.root.hidden;
  }

  show(opts: { selectionText: string; onSubmit: (r: PaletteResult) => void; onClose: () => void }): void {
    this.hasSelection = opts.selectionText.trim().length > 0;
    this.onSubmit = opts.onSubmit;
    this.onClose = opts.onClose;
    this.root.hidden = false;
    this.input.value = '';
    this.input.placeholder = this.hasSelection ? '让 Agent 处理选中内容…' : '让 Agent 处理整篇文档…';
    this.ctx.innerHTML = this.hasSelection
      ? `<span class="chip sel">选区 ${opts.selectionText.trim().length} 字</span><span class="chip">${esc(
          opts.selectionText.trim().slice(0, 48),
        )}${opts.selectionText.trim().length > 48 ? '…' : ''}</span>`
      : '<span class="chip">整篇文档</span><span class="chip">知识库可检索</span>';
    this.active = 0;
    this.render();
    this.input.focus();
  }

  close(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.onClose();
  }

  private render(): void {
    const q = this.input.value.trim().toLowerCase();
    this.filtered = COMMANDS.filter((c) => {
      if (c.needsSelection && !this.hasSelection) return false;
      if (!q) return true;
      return c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q) || c.id.includes(q);
    });
    if (this.active >= this.filtered.length) this.active = Math.max(0, this.filtered.length - 1);

    const custom = q
      ? `<div class="pal-item custom ${this.filtered.length === 0 ? 'active' : ''}" data-custom="1">
           <div class="pal-main"><span class="pal-icon">✦</span><span>发送给 Agent：<b>${esc(q)}</b></span></div>
           <div class="pal-key">↩</div>
         </div>`
      : '';

    const rows = this.filtered
      .map(
        (c, i) => `<div class="pal-item ${i === this.active && !(q && this.filtered.length === 0) ? 'active' : ''}" data-id="${c.id}">
            <div class="pal-main"><span class="pal-icon">${c.mode === 'ask' ? '?' : '✦'}</span>
              <span>${esc(c.label)}<em>${esc(c.hint)}</em></span></div>
          </div>`,
      )
      .join('');

    this.list.innerHTML =
      custom + rows ||
      `<div class="pal-empty">直接输入指令，回车交给 Agent（${MOD}K 可随时唤起）</div>`;

    this.list.querySelectorAll<HTMLElement>('.pal-item').forEach((row) => {
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        if (row.dataset.custom) this.submitCustom();
        else this.submitCommand(row.dataset.id!);
      });
    });
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const n = this.filtered.length;
      if (n > 0) this.active = ((this.active + delta) % n + n) % n;
      this.render();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const typed = this.input.value.trim();
      // 输入了内容且没有主动上下移动过 → 优先当作自定义指令
      if (typed && this.filtered.length === 0) return this.submitCustom();
      if (typed && this.active === 0 && !this.filtered.some((c) => c.label.toLowerCase() === typed.toLowerCase())) {
        return this.submitCustom();
      }
      const cmd = this.filtered[this.active];
      if (cmd) this.submitCommand(cmd.id);
      else if (typed) this.submitCustom();
    }
  }

  private submitCustom(): void {
    const text = this.input.value.trim();
    if (!text) return;
    this.root.hidden = true;
    this.onSubmit({ prompt: text, mode: 'agent' });
  }

  private submitCommand(id: string): void {
    const cmd = COMMANDS.find((c) => c.id === id);
    if (!cmd) return;
    const typed = this.input.value.trim();
    this.root.hidden = true;
    if (cmd.mode === 'ask') {
      this.onSubmit({ prompt: typed || '请基于这篇文档和知识库，说明它的核心内容与可能的问题。', mode: 'ask' });
      return;
    }
    this.onSubmit({ prompt: cmd.prompt ?? typed, mode: 'agent' });
  }
}
