import { $, el, esc } from '../lib/dom.js';
import { toast } from './toast.js';

interface PreviewChunk {
  chunkIndex: number;
  heading: string;
  text: string;
}

let openState = false;

/** 弹窗是否正在展示（全局快捷键据此让路，用法同 confirmOpen） */
export function sourcePreviewOpen(): boolean {
  return openState;
}

/**
 * 「来源」面板点击文件名弹出的只读预览：把该来源的全部分块按标题分组展示。
 *
 * 不做无损拼接——chunk 之间存在字符级重叠（见 src/chunker.ts 的 pack()），
 * 硬拼接会导致文字重复且没有可靠的去重方式；按标题分组、chunk 逐条堆叠更诚实，
 * 也不会展示出错误内容。
 */
export class SourcePreview {
  private root = $('#source-preview');
  private titleEl = $('#source-preview-title');
  private bodyEl = $('#source-preview-body');
  private closeBtn = $('#source-preview-close') as HTMLButtonElement;
  private returnFocus: HTMLElement | null = null;
  private onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.hide();
    }
  };
  private onBackdrop = (e: MouseEvent): void => {
    if (e.target === this.root) this.hide();
  };

  constructor() {
    this.closeBtn.addEventListener('click', () => this.hide());
  }

  show(source: string): void {
    this.returnFocus = document.activeElement as HTMLElement | null;
    this.titleEl.textContent = source;
    this.bodyEl.innerHTML = `<div class="preview-loading">正在加载「${esc(source)}」…</div>`;
    this.root.hidden = false;
    openState = true;
    document.addEventListener('keydown', this.onKey, true);
    this.root.addEventListener('mousedown', this.onBackdrop);
    this.closeBtn.focus();

    void this.load(source);
  }

  hide(): void {
    if (!openState) return;
    this.root.hidden = true;
    openState = false;
    document.removeEventListener('keydown', this.onKey, true);
    this.root.removeEventListener('mousedown', this.onBackdrop);
    this.bodyEl.innerHTML = '';
    this.returnFocus?.focus?.();
  }

  private async load(source: string): Promise<void> {
    try {
      const res = await fetch(`/sources/${encodeURIComponent(source)}/chunks`);
      const data = (await res.json().catch(() => ({}))) as { error?: string; chunks?: PreviewChunk[] };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      // 用户可能在加载期间已经关闭了弹窗或换成了别的来源，此时不该把过期结果画上去
      if (!openState || this.titleEl.textContent !== source) return;
      this.render(data.chunks ?? []);
    } catch (err) {
      if (!openState) return;
      const message = err instanceof Error ? err.message : String(err);
      toast(`加载来源内容失败：${message}`, 'err');
      this.hide();
    }
  }

  private render(chunks: PreviewChunk[]): void {
    if (chunks.length === 0) {
      this.bodyEl.innerHTML = `<div class="preview-empty">这个来源没有可展示的内容。</div>`;
      return;
    }

    this.bodyEl.innerHTML = '';
    let group: HTMLElement | null = null;
    let groupHeading: string | null = null;

    for (const chunk of chunks) {
      if (chunk.heading !== groupHeading || !group) {
        groupHeading = chunk.heading;
        group = el('div', 'preview-group');
        group.innerHTML = `<div class="preview-heading">${esc(chunk.heading || '正文')}</div>`;
        this.bodyEl.append(group);
      }
      const piece = el('div', 'preview-chunk', esc(chunk.text));
      group.append(piece);
    }
  }
}
