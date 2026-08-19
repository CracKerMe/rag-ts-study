import { $, el, esc } from '../lib/dom.js';
import { toast } from './toast.js';
import type { SourceHit } from '../agent/protocol.js';

const SUPPORTED = /\.(pdf|docx|md|markdown|txt)$/i;
const MAX_BYTES = 50 * 1024 * 1024;

let openState = false;

/** 弹窗是否正在展示（全局快捷键据此让路，用法同 confirmOpen） */
export function addSourceOpen(): boolean {
  return openState;
}

interface PendingFile {
  file: File;
  checked: boolean;
  /** 提交过程中的逐个状态，失败时保留原因让用户能重试其余文件 */
  state: 'idle' | 'uploading' | 'done' | 'error';
  message: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 「+ 添加来源」弹窗：检索召回 + 本地上传两条入口，勾选后一并加入当前来源。
 *
 * 为什么检索召回也算"添加来源"：知识库是共享的，右侧面板列出的是全部已入库文档，
 * 用户真正关心的是"这次写作要让 Agent 看哪些资料"。凭文件名从长列表里挑很难，
 * 所以这里让用户用一句话去召回，看到佐证片段后再决定把哪些文档纳入检索范围。
 * 本地上传则是走 /ingest 入库，入库成功后同样自动纳入。
 */
export class AddSourceModal {
  private root = $('#add-source');
  private tabsEl = $('#add-source-tabs');
  private searchPane = $('#add-source-search');
  private uploadPane = $('#add-source-upload');
  private queryInput = $('#add-source-query') as HTMLInputElement;
  private runBtn = $('#add-source-run') as HTMLButtonElement;
  private resultsEl = $('#add-source-results');
  private dropEl = $('#add-source-drop');
  private pickBtn = $('#add-source-pick') as HTMLButtonElement;
  private filesEl = $('#add-source-files');
  private fileInput = $('#add-source-file-input') as HTMLInputElement;
  private countEl = $('#add-source-count');
  private submitBtn = $('#add-source-submit') as HTMLButtonElement;
  private cancelBtn = $('#add-source-cancel') as HTMLButtonElement;
  private closeBtn = $('#add-source-close') as HTMLButtonElement;

  private hits: SourceHit[] = [];
  private picked = new Set<string>();
  private files: PendingFile[] = [];
  /** 已在当前来源里的文档：仍然展示，但不能重复勾选（勾了也不会有任何变化） */
  private enabled = new Set<string>();
  private searching = false;
  private submitting = false;
  private onAdd: (sources: string[]) => void | Promise<void>;
  private returnFocus: HTMLElement | null = null;

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };
  private onBackdrop = (e: MouseEvent): void => {
    if (e.target === this.root) this.close();
  };

  constructor(opts: { onAdd: (sources: string[]) => void | Promise<void> }) {
    this.onAdd = opts.onAdd;
    this.tabsEl.querySelectorAll<HTMLButtonElement>('button[data-pane]').forEach((btn) => {
      btn.addEventListener('click', () => this.setPane(btn.dataset.pane === 'upload' ? 'upload' : 'search'));
    });
    this.runBtn.addEventListener('click', () => void this.search());
    this.queryInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        void this.search();
      }
    });
    this.pickBtn.addEventListener('click', () => this.fileInput.click());
    this.fileInput.addEventListener('change', () => {
      this.addFiles([...(this.fileInput.files ?? [])]);
      this.fileInput.value = '';
    });
    this.dropEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dropEl.classList.add('over');
    });
    this.dropEl.addEventListener('dragleave', () => this.dropEl.classList.remove('over'));
    this.dropEl.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dropEl.classList.remove('over');
      this.addFiles([...((e as DragEvent).dataTransfer?.files ?? [])]);
    });
    this.submitBtn.addEventListener('click', () => void this.submit());
    this.cancelBtn.addEventListener('click', () => this.close());
    this.closeBtn.addEventListener('click', () => this.close());
  }

  /** 打开弹窗；enabled 是当前已在来源里的文件名，用于标出"已在来源中" */
  show(enabled: Iterable<string>): void {
    this.enabled = new Set(enabled);
    this.hits = [];
    this.picked.clear();
    this.files = [];
    this.searching = false;
    this.submitting = false;
    this.queryInput.value = '';
    this.setPane('search');
    this.renderResults();
    this.renderFiles();
    this.renderFooter();

    this.returnFocus = document.activeElement as HTMLElement | null;
    this.root.hidden = false;
    openState = true;
    document.addEventListener('keydown', this.onKey, true);
    this.root.addEventListener('mousedown', this.onBackdrop);
    this.queryInput.focus();
  }

  private close(): void {
    if (!openState) return;
    // 上传还在跑的时候关掉，已入库的文件就白入库了（用户看不到它被加进来）
    if (this.submitting) {
      toast('正在入库，请稍候…', 'err');
      return;
    }
    this.root.hidden = true;
    openState = false;
    document.removeEventListener('keydown', this.onKey, true);
    this.root.removeEventListener('mousedown', this.onBackdrop);
    this.returnFocus?.focus?.();
  }

  private setPane(pane: 'search' | 'upload'): void {
    this.tabsEl.querySelectorAll<HTMLButtonElement>('button[data-pane]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pane === pane);
    });
    this.searchPane.hidden = pane !== 'search';
    this.uploadPane.hidden = pane === 'search';
  }

  // ---------- 检索召回 ----------

  private async search(): Promise<void> {
    const query = this.queryInput.value.trim();
    if (!query) {
      this.queryInput.focus();
      return;
    }
    if (this.searching) return;
    this.searching = true;
    this.runBtn.disabled = true;
    this.resultsEl.innerHTML = `<div class="add-source-empty">正在检索知识库…</div>`;
    try {
      const res = await fetch('/sources/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; results?: SourceHit[] };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (!openState) return; // 用户已经关掉弹窗，过期结果不该再画上去
      this.hits = data.results ?? [];
      this.renderResults();
    } catch (err) {
      if (!openState) return;
      const message = err instanceof Error ? err.message : String(err);
      toast(`检索失败：${message}`, 'err');
      this.resultsEl.innerHTML = `<div class="add-source-empty">检索失败：${esc(message)}</div>`;
    } finally {
      this.searching = false;
      this.runBtn.disabled = false;
      this.renderFooter();
    }
  }

  private renderResults(): void {
    if (this.hits.length === 0) {
      this.resultsEl.innerHTML = this.queryInput.value.trim()
        ? `<div class="add-source-empty">没有召回到相关来源，换个说法试试。</div>`
        : `<div class="add-source-empty">用一句话描述你要找的资料，从知识库里召回候选来源。</div>`;
      return;
    }

    this.resultsEl.innerHTML = '';
    for (const hit of this.hits) {
      const already = this.enabled.has(hit.source);
      const checked = already || this.picked.has(hit.source);
      const row = el('label', `hit-row${already ? ' already' : ''}`);
      row.innerHTML =
        `<span class="cb">` +
        `<input type="checkbox" ${checked ? 'checked' : ''} ${already ? 'disabled' : ''} ` +
        `aria-label="添加「${esc(hit.source)}」到当前来源" />` +
        `<span class="cb-box">` +
        `<svg class="check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7"/></svg>` +
        `<svg class="dash" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>` +
        `</span>` +
        `</span>` +
        `<div class="hit-main">` +
        `<div class="hit-head">` +
        `<span class="hit-name" title="${esc(hit.source)}">${esc(hit.source)}</span>` +
        (already ? `<span class="hit-tag">已在来源中</span>` : '') +
        `</div>` +
        `<div class="hit-meta">命中 ${hit.hits} 块 · 相关度 ${hit.score.toFixed(2)}` +
        (hit.heading ? ` · ${esc(hit.heading)}` : '') +
        `</div>` +
        `<div class="hit-snippet">${esc(hit.snippet.slice(0, 220))}${hit.snippet.length > 220 ? '…' : ''}</div>` +
        `</div>`;

      const checkbox = row.querySelector('input') as HTMLInputElement;
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) this.picked.add(hit.source);
        else this.picked.delete(hit.source);
        this.renderFooter();
      });
      this.resultsEl.append(row);
    }
  }

  // ---------- 本地上传 ----------

  private addFiles(incoming: File[]): void {
    let rejected = 0;
    for (const file of incoming) {
      if (!SUPPORTED.test(file.name)) {
        rejected++;
        continue;
      }
      if (file.size > MAX_BYTES) {
        toast(`「${file.name}」超过 50MB，无法上传`, 'err');
        continue;
      }
      // 同名文件重复拖进来只保留一份，否则会被入库两次
      if (this.files.some((f) => f.file.name === file.name && f.file.size === file.size)) continue;
      this.files.push({ file, checked: true, state: 'idle', message: '' });
    }
    if (rejected > 0) toast(`已忽略 ${rejected} 个不支持的文件（仅支持 pdf / docx / md / markdown / txt）`, 'err');
    this.renderFiles();
    this.renderFooter();
  }

  private renderFiles(): void {
    if (this.files.length === 0) {
      this.filesEl.innerHTML = '';
      return;
    }
    this.filesEl.innerHTML = '';
    for (const item of this.files) {
      const row = el('div', `file-row ${item.state}`);
      const status =
        item.state === 'uploading'
          ? '正在解析入库…'
          : item.state === 'done'
            ? item.message || '已入库'
            : item.state === 'error'
              ? item.message || '入库失败'
              : formatSize(item.file.size);
      row.innerHTML =
        `<span class="cb">` +
        `<input type="checkbox" ${item.checked ? 'checked' : ''} ${item.state === 'idle' ? '' : 'disabled'} ` +
        `aria-label="上传「${esc(item.file.name)}」" />` +
        `<span class="cb-box">` +
        `<svg class="check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7"/></svg>` +
        `<svg class="dash" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>` +
        `</span>` +
        `</span>` +
        `<div class="file-main">` +
        `<div class="file-name" title="${esc(item.file.name)}">${esc(item.file.name)}</div>` +
        `<div class="file-meta">${esc(status)}</div>` +
        `</div>` +
        (item.state === 'idle'
          ? `<button type="button" class="file-del" aria-label="移除" title="移除"><svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg></button>`
          : '');

      const checkbox = row.querySelector('input') as HTMLInputElement;
      checkbox.addEventListener('change', () => {
        item.checked = checkbox.checked;
        this.renderFooter();
      });
      row.querySelector('.file-del')?.addEventListener('click', () => {
        this.files = this.files.filter((f) => f !== item);
        this.renderFiles();
        this.renderFooter();
      });
      this.filesEl.append(row);
    }
  }

  // ---------- 提交 ----------

  private pendingUploads(): PendingFile[] {
    return this.files.filter((f) => f.checked && f.state !== 'done');
  }

  private renderFooter(): void {
    const uploads = this.pendingUploads().length;
    const parts: string[] = [];
    if (this.picked.size > 0) parts.push(`已选 ${this.picked.size} 个召回来源`);
    if (uploads > 0) parts.push(`${uploads} 个待上传文件`);
    this.countEl.textContent = parts.join(' · ');
    this.submitBtn.disabled = this.submitting || (this.picked.size === 0 && uploads === 0);
    this.submitBtn.textContent = this.submitting ? '正在添加…' : '添加到当前来源';
  }

  private async submit(): Promise<void> {
    const uploads = this.pendingUploads();
    const added = [...this.picked];
    if (added.length === 0 && uploads.length === 0) return;

    this.submitting = true;
    this.renderFooter();
    let failed = 0;
    // 逐个上传而不是并发：入库要跑解析 + 向量化，并发只会互相拖慢，还看不清是哪个失败了
    for (const item of uploads) {
      item.state = 'uploading';
      item.message = '';
      this.renderFiles();
      try {
        const form = new FormData();
        form.append('file', item.file);
        const res = await fetch('/ingest', { method: 'POST', body: form });
        const data = (await res.json().catch(() => ({}))) as { error?: string; source?: string; chunks?: number };
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        item.state = 'done';
        item.message = `已入库 · ${data.chunks ?? 0} 块`;
        added.push(data.source || item.file.name);
      } catch (err) {
        failed++;
        item.state = 'error';
        item.message = err instanceof Error ? err.message : String(err);
      }
      this.renderFiles();
    }

    this.submitting = false;
    this.renderFooter();

    if (failed > 0) {
      // 有失败就留在弹窗里：用户能看到是哪个文件挂了，其余成功的照常生效
      toast(`${failed} 个文件入库失败，请查看列表`, 'err');
      if (added.length > 0) {
        added.forEach((s) => this.enabled.add(s));
        this.picked.clear();
        this.renderResults();
        this.renderFooter();
        void this.onAdd(added);
      }
      return;
    }
    this.close();
    void this.onAdd(added);
  }
}
