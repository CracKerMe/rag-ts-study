import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { SourceDoc } from '../../agent/protocol.js';
import { confirmDialog } from './ConfirmHost.js';
import { toast } from './ToastHost.js';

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
function extLabel(name: string): string {
  const ext = sourceExt(name);
  return ext === 'markdown' ? 'MD' : ext.toUpperCase().slice(0, 4);
}
function extTone(name: string): string {
  const ext = sourceExt(name);
  if (ext === 'pdf') return 'bg-ed-danger-bg text-ed-danger';
  if (ext === 'docx') return 'bg-ed-primary-tint text-ed-primary';
  return 'bg-ed-panel-sunk text-ed-text-secondary';
}

export interface SourcesPanelHandle {
  getEnabledSources: () => string[] | undefined;
  summary: () => { total: number; enabled: number } | null;
  enabledSourceNames: () => string[];
  addSources: (sources: string[]) => Promise<void>;
}

function Checkbox({ checked, indeterminate, disabled, onChange, ariaLabel }: { checked: boolean; indeterminate?: boolean; disabled?: boolean; onChange: (v: boolean) => void; ariaLabel: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate;
  }, [indeterminate]);
  return (
    <span className="cb relative block h-[18px] w-[18px] flex-none">
      <input
        ref={ref}
        type="checkbox"
        className="absolute inset-0 z-[1] m-0 h-full w-full cursor-pointer opacity-0"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        className={`pointer-events-none absolute inset-0 grid place-items-center rounded-md border-[1.5px] transition-colors ${
          checked ? 'border-ed-primary bg-ed-primary' : indeterminate ? 'border-ed-primary bg-ed-primary-soft' : 'border-ed-border-strong bg-ed-panel'
        }`}
      >
        <svg className={`col-start-1 row-start-1 h-[11px] w-[11px] stroke-white transition-[opacity,transform] ${checked ? 'scale-100 opacity-100' : 'scale-[0.4] opacity-0'}`} viewBox="0 0 24 24" fill="none" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
          <path d="m5 12 4.5 4.5L19 7" />
        </svg>
        <svg className={`col-start-1 row-start-1 h-[11px] w-[11px] stroke-ed-primary transition-[opacity,transform] ${indeterminate && !checked ? 'scale-100 opacity-100' : 'scale-[0.4] opacity-0'}`} viewBox="0 0 24 24" fill="none" strokeWidth={2.6} strokeLinecap="round">
          <path d="M5 12h14" />
        </svg>
      </span>
    </span>
  );
}

/** 编辑器右侧「来源」Tab：列出已入库文档，可勾选启用/禁用、上传新来源、删除来源。 */
export const SourcesPanel = forwardRef<SourcesPanelHandle, { onChange: () => void; onPreview: (source: string) => void }>(function SourcesPanel(
  { onChange, onPreview },
  ref,
) {
  const [docs, setDocs] = useState<SourceDoc[]>([]);
  const [loading, setLoading] = useState(false);
  const [disabled, setDisabledState] = useState<Set<string>>(() => loadDisabled());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const docsRef = useRef(docs);
  docsRef.current = docs;

  function setDisabled(next: Set<string>): void {
    saveDisabled(next);
    setDisabledState(next);
  }

  async function refresh(): Promise<void> {
    setLoading(true);
    try {
      const res = await fetch('/sources');
      const data = (await res.json().catch(() => ({}))) as { error?: string; sources?: SourceDoc[] };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setDocs(data.sources ?? []);
    } catch (err) {
      toast(`加载来源列表失败：${err instanceof Error ? err.message : String(err)}`, 'err');
      setDocs([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    onChangeRef.current();
  }, [docs, disabled]);

  async function upload(file: File): Promise<void> {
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
      await refresh();
    } catch (err) {
      toast(`入库失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  }

  async function remove(source: string): Promise<void> {
    const ok = await confirmDialog({
      title: '删除这个来源？',
      body: `将从知识库中彻底删除「<b>${source}</b>」的全部分块，且<b>无法恢复</b>。这不影响已经导入到编辑器正文里的内容。`,
      okLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await fetch(`/sources/${encodeURIComponent(source)}`, { method: 'DELETE' });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const next = new Set(disabledRef.current);
      next.delete(source);
      setDisabled(next);
      toast(`已删除「${source}」`, 'ok');
      await refresh();
    } catch (err) {
      toast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  }

  function toggle(source: string, on: boolean): void {
    const next = new Set(disabledRef.current);
    if (on) next.delete(source);
    else next.add(source);
    setDisabled(next);
  }

  function toggleAll(): void {
    const allEnabled = docsRef.current.every((d) => !disabledRef.current.has(d.source));
    const next = allEnabled ? new Set(docsRef.current.map((d) => d.source)) : new Set<string>();
    setDisabled(next);
  }

  useImperativeHandle(
    ref,
    () => ({
      getEnabledSources: () => {
        if (docsRef.current.length === 0) return undefined;
        const enabled = docsRef.current.map((d) => d.source).filter((s) => !disabledRef.current.has(s));
        if (enabled.length === docsRef.current.length) return undefined;
        return enabled;
      },
      summary: () => {
        if (docsRef.current.length === 0) return null;
        const enabled = docsRef.current.filter((d) => !disabledRef.current.has(d.source)).length;
        return { total: docsRef.current.length, enabled };
      },
      enabledSourceNames: () => docsRef.current.map((d) => d.source).filter((s) => !disabledRef.current.has(s)),
      addSources: async (sources: string[]) => {
        if (sources.length === 0) return;
        const next = new Set(disabledRef.current);
        sources.forEach((s) => next.delete(s));
        setDisabled(next);
        await refresh();
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const enabledCount = docs.filter((d) => !disabled.has(d.source)).length;
  const countTone = docs.length === 0 ? '' : enabledCount === 0 ? 'text-ed-warn bg-ed-warn-bg border-[rgba(183,121,31,0.26)]' : enabledCount < docs.length ? 'text-ed-primary bg-ed-primary-soft border-[rgba(91,91,214,0.24)]' : 'text-ed-success bg-ed-success-bg border-[rgba(23,147,107,0.22)]';

  return (
    <section className="sources-panel ed-scroll flex flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 pb-3.5 pt-3">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          className="btn ghost rounded-lg border border-transparent bg-transparent px-3 py-[3px] text-xs font-semibold text-ed-text-secondary transition-colors hover:bg-ed-primary-tint"
          onClick={() => fileInputRef.current?.click()}
        >
          ＋ 添加来源
        </button>
        <span className="flex-1" />
        {docs.length > 0 && (
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-[3px] text-[11.5px] font-bold tabular-nums ${countTone}`}>
            {enabledCount}/{docs.length} 已启用
          </span>
        )}
      </div>
      <p className="flex items-center gap-1.5 text-[11.5px] leading-normal text-ed-text-faint">勾选的来源参与 Agent 检索，未勾选会被排除</p>

      {docs.length > 0 && (
        <label className="select-all flex cursor-pointer items-center gap-[9px] rounded-[10px] border border-dashed border-ed-border-strong bg-ed-panel-soft px-2.5 py-2 transition-colors hover:border-[rgba(91,91,214,0.45)] hover:bg-[#f6f6fd] select-none">
          <Checkbox
            checked={enabledCount === docs.length}
            indeterminate={enabledCount > 0 && enabledCount < docs.length}
            onChange={() => toggleAll()}
            ariaLabel="全选来源"
          />
          <span className={`text-xs font-semibold ${enabledCount > 0 ? 'text-ed-primary' : 'text-ed-text-secondary'}`}>全选</span>
        </label>
      )}

      <div className="flex flex-col gap-1.5">
        {loading && docs.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-ed-border bg-ed-panel-soft px-4.5 py-6.5 text-center text-[12.5px] leading-[1.7] text-ed-text-faint">正在加载来源列表…</div>
        ) : docs.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-ed-border bg-ed-panel-soft px-4.5 py-6.5 text-center text-[12.5px] leading-[1.7] text-ed-text-faint">还没有已入库的文档，点击上方「添加来源」导入。</div>
        ) : (
          docs.map((doc) => {
            const on = !disabled.has(doc.source);
            return (
              <div
                key={doc.source}
                className={`source-row flex cursor-pointer items-center gap-2.5 rounded-[10px] border border-ed-border px-2.5 py-[9px] transition-[border-color,box-shadow] hover:border-ed-border-strong hover:shadow-[0_1px_4px_rgba(24,30,60,0.05)] ${on ? 'bg-ed-panel' : 'bg-ed-panel-soft'}`}
                onClick={() => onPreview(doc.source)}
              >
                <span onClick={(e) => e.stopPropagation()}>
                  <Checkbox checked={on} onChange={(v) => toggle(doc.source, v)} ariaLabel={`启用「${doc.source}」参与检索`} />
                </span>
                <span aria-hidden className={`flex h-[34px] w-[34px] flex-none select-none items-center justify-center rounded-[9px] text-[9.5px] font-extrabold tracking-wide ${extTone(doc.source)}`}>
                  {extLabel(doc.source)}
                </span>
                <div className="min-w-0 flex-1" title="点击预览内容">
                  <div className={`overflow-hidden text-ellipsis whitespace-nowrap text-[12.5px] font-semibold transition-colors ${on ? 'text-ed-text' : 'text-ed-text-faint'}`} title={doc.source}>
                    {doc.source}
                  </div>
                  <div className="mt-0.5 text-[11px] tabular-nums text-ed-text-faint">
                    {doc.chunks} 块 · {formatDate(doc.createdAt)}
                    {doc.version > 1 && (
                      <span className="ml-1.5 rounded-full bg-ed-warn-bg px-1.5 py-px font-bold text-ed-warn" title={`已重新入库 ${doc.version} 次，最近一次：${formatDate(doc.updatedAt)}`}>
                        v{doc.version}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="source-view grid h-[26px] w-[26px] flex-none place-items-center rounded-lg text-ed-text-faint transition-colors hover:bg-ed-primary-soft hover:text-ed-primary"
                  title="查看源文件"
                  aria-label="查看源文件"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onPreview(doc.source);
                  }}
                >
                  <svg viewBox="0 0 24 24" className="h-[15px] w-[15px] stroke-current" fill="none" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="source-del grid h-[26px] w-[26px] flex-none place-items-center rounded-lg text-ed-text-faint transition-colors hover:bg-ed-danger-bg hover:text-ed-danger"
                  title="删除来源"
                  aria-label="删除来源"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void remove(doc.source);
                  }}
                >
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 stroke-current" fill="none" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 6h18" />
                    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                    <path d="M10 11v6" />
                    <path d="M14 11v6" />
                  </svg>
                </button>
              </div>
            );
          })
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        hidden
        accept=".pdf,.docx,.md,.markdown,.txt"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void upload(file);
        }}
      />
    </section>
  );
});
