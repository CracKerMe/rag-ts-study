import { $, el, esc } from '../lib/dom.js';
import { confirmDialog } from './confirm.js';
import { toast } from './toast.js';
import type { SourceDoc } from '../agent/protocol.js';

const DISABLED_KEY = 'agent-editor:disabled-sources';
const SUPPORTED = /\.(pdf|docx|md|markdown|txt)$/i;

function loadDisabled(): Set<string> {
  try {
    const raw = localStorage.getItem(DISABLED_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveDisabled(disabled: Set<string>): void {
  try {
    localStorage.setItem(DISABLED_KEY, JSON.stringify([...disabled]));
  } catch {
    /* 隐私模式下写不了 localStorage，不影响本次会话 */
  }
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function sourceExt(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toLowerCase() : 'other';
}
/** 来源行类型徽章：按扩展名区分视觉（pdf 红 / docx 蓝 / 其余灰） */
function extClass(name: string): string {
  const ext = sourceExt(name);
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (ext === 'md' || ext === 'markdown') return 'md';
  if (ext === 'txt') return 'txt';
  return 'other';
}
function extLabel(name: string): string {
  const ext = sourceExt(name);
  return ext === 'markdown' ? 'MD' : ext.toUpperCase().slice(0, 4);
}

/**
 * 编辑器右侧「来源」Tab：列出已入库文档，可勾选启用/禁用（决定 Agent 检索范围）、
 * 上传新来源、删除来源。参考 NotebookLM 的来源管理，但检索范围过滤是本项目独有的能力
 * （NotebookLM 的"来源"本身就是硬边界，这里的知识库是共享的，所以用勾选来模拟范围）。
 */
export class SourcesPanel {
  private list = $('#sources-list');
  private fileInput = $('#sources-file-input') as HTMLInputElement;
  private selectAllWrap = $('#sources-select-all-wrap') as HTMLLabelElement;
  private selectAllInput = $('#sources-select-all') as HTMLInputElement;
  private countEl = $('#sources-count') as HTMLElement;
  private disabled = loadDisabled();
  private docs: SourceDoc[] = [];
  private loading = false;
  private onChange: () => void;
  private onPreview: (source: string) => void;

  constructor(opts: { onChange: () => void; onPreview: (source: string) => void }) {
    this.onChange = opts.onChange;
    this.onPreview = opts.onPreview;
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) void this.upload(file);
    });
    this.selectAllInput.addEventListener('change', () => this.toggleAll());
    void this.refresh();
  }

  /** 全部启用时返回 undefined（不发送过滤，走后端全库检索的兼容路径） */
  getEnabledSources(): string[] | undefined {
    if (this.docs.length === 0) return undefined;
    const enabled = this.docs.map((d) => d.source).filter((s) => !this.disabled.has(s));
    if (enabled.length === this.docs.length) return undefined;
    return enabled;
  }

  /** 供状态提示 chip 使用 */
  summary(): { total: number; enabled: number } | null {
    if (this.docs.length === 0) return null;
    const enabled = this.docs.filter((d) => !this.disabled.has(d.source)).length;
    return { total: this.docs.length, enabled };
  }

  /** 「添加来源」弹窗需要知道哪些来源已经在当前启用范围内 */
  enabledSourceNames(): string[] {
    return this.docs.map((d) => d.source).filter((s) => !this.disabled.has(s));
  }

  /**
   * 把「添加来源」弹窗里勾选/新上传的来源纳入检索范围。
   * 上传的文件本来就不在 disabled 里（新入库默认启用），这里主要是为已存在但
   * 之前被用户关掉的来源翻牌；随后刷新列表以拉到新入库文档的元数据。
   */
  async addSources(sources: string[]): Promise<void> {
    if (sources.length === 0) return;
    sources.forEach((s) => this.disabled.delete(s));
    saveDisabled(this.disabled);
    await this.refresh();
    this.onChange();
  }

  async refresh(): Promise<void> {
    this.loading = true;
    this.render();
    try {
      const res = await fetch('/sources');
      const data = (await res.json().catch(() => ({}))) as { error?: string; sources?: SourceDoc[] };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      this.docs = data.sources ?? [];
    } catch (err) {
      toast(`加载来源列表失败：${err instanceof Error ? err.message : String(err)}`, 'err');
      this.docs = [];
    } finally {
      this.loading = false;
      this.render();
      // 列表就绪后必须通知外层刷新状态提示，否则页面加载 / 切换 Tab 后
      // 会一直停留在初始化时的「知识库为空 / 无启用来源」旧文案上
      this.onChange();
    }
  }

  private async upload(file: File): Promise<void> {
    if (!SUPPORTED.test(file.name)) {
      toast('仅支持 pdf / docx / md / markdown / txt', 'err');
      return;
    }
    toast(`正在解析并入库「${file.name}」…（含向量化）`);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/ingest', { method: 'POST', body: form });
      const data = (await res.json().catch(() => ({}))) as { error?: string; source?: string; chunks?: number };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      toast(`已入库「${data.source}」，共 ${data.chunks} 个分块`, 'ok');
      await this.refresh();
      this.onChange();
    } catch (err) {
      toast(`入库失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  }

  private async remove(source: string): Promise<void> {
    const ok = await confirmDialog({
      title: '删除这个来源？',
      body: `将从知识库中彻底删除「<b>${esc(source)}</b>」的全部分块，且<b>无法恢复</b>。这不影响已经导入到编辑器正文里的内容。`,
      okLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await fetch(`/sources/${encodeURIComponent(source)}`, { method: 'DELETE' });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      this.disabled.delete(source);
      saveDisabled(this.disabled);
      toast(`已删除「${source}」`, 'ok');
      await this.refresh();
      this.onChange();
    } catch (err) {
      toast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  }

  private toggle(source: string, on: boolean): void {
    if (on) this.disabled.delete(source);
    else this.disabled.add(source);
    saveDisabled(this.disabled);
    this.onChange();
  }

  private toggleAll(): void {
    const allEnabled = this.docs.every((d) => !this.disabled.has(d.source));
    if (allEnabled) this.docs.forEach((d) => this.disabled.add(d.source));
    else this.disabled.clear();
    saveDisabled(this.disabled);
    this.render();
    this.onChange();
  }

  /** 全选是自定义 checkbox（视觉由 .cb 处理），checked / indeterminate 两个原生属性照常驱动 */
  private updateSelectAll(): void {
    if (this.docs.length === 0) {
      this.selectAllWrap.hidden = true;
      return;
    }
    this.selectAllWrap.hidden = false;
    const enabledCount = this.docs.filter((d) => !this.disabled.has(d.source)).length;
    this.selectAllInput.checked = enabledCount === this.docs.length;
    this.selectAllInput.indeterminate = enabledCount > 0 && enabledCount < this.docs.length;
  }

  /** 工具栏右侧的启用计数 chip：全部/部分/无 三态着色 */
  private updateCount(): void {
    if (this.docs.length === 0) {
      this.countEl.hidden = true;
      return;
    }
    const enabled = this.docs.filter((d) => !this.disabled.has(d.source)).length;
    this.countEl.hidden = false;
    this.countEl.textContent = `${enabled}/${this.docs.length} 已启用`;
    this.countEl.classList.toggle('partial', enabled > 0 && enabled < this.docs.length);
    this.countEl.classList.toggle('none', enabled === 0);
  }

  private render(): void {
    this.updateSelectAll();
    this.updateCount();

    if (this.loading && this.docs.length === 0) {
      this.list.innerHTML = `<div class="sources-empty">正在加载来源列表…</div>`;
      return;
    }
    if (this.docs.length === 0) {
      this.list.innerHTML = `<div class="sources-empty">还没有已入库的文档，点击上方「添加来源」导入。</div>`;
      return;
    }

    this.list.innerHTML = '';
    for (const doc of this.docs) {
      const on = !this.disabled.has(doc.source);
      const row = el('div', `source-row${on ? '' : ' off'}`);
      row.innerHTML =
        `<label class="cb">` +
        `<input type="checkbox" ${on ? 'checked' : ''} aria-label="启用「${esc(doc.source)}」参与检索" />` +
        `<span class="cb-box">` +
        `<svg class="check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7"/></svg>` +
        `<svg class="dash" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>` +
        `</span>` +
        `</label>` +
        `<span class="source-type t-${extClass(doc.source)}" aria-hidden="true">${extLabel(doc.source)}</span>` +
        `<div class="source-main" title="点击预览内容">` +
        `<div class="source-name" title="${esc(doc.source)}">${esc(doc.source)}</div>` +
        `<div class="source-meta">${doc.chunks} 块 · ${esc(formatDate(doc.createdAt))}</div>` +
        `</div>` +
        `<button type="button" class="source-view" title="查看源文件" aria-label="查看源文件">` +
        `<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/><path d="m15.5 8.5.5.5"/></svg>` +
        `</button>` +
        `<button type="button" class="source-del" title="删除来源" aria-label="删除来源">` +
        `<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>` +
        `</button>`;

      const checkbox = row.querySelector('input') as HTMLInputElement;
      checkbox.addEventListener('change', () => {
        this.toggle(doc.source, checkbox.checked);
        row.classList.toggle('off', !checkbox.checked);
        this.updateSelectAll();
        this.updateCount();
      });
      const main = row.querySelector('.source-main') as HTMLElement;
      main.addEventListener('click', () => this.onPreview(doc.source));
      const viewBtn = row.querySelector('.source-view') as HTMLButtonElement;
      viewBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.onPreview(doc.source);
      });
      const delBtn = row.querySelector('.source-del') as HTMLButtonElement;
      delBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.remove(doc.source);
      });

      this.list.append(row);
    }
  }
}
