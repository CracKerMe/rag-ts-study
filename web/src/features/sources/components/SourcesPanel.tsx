import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { EyeIcon, FolderOpenIcon, CircleNotchIcon, PlusIcon, TrashIcon } from '@phosphor-icons/react';
import { StaggerItem, StaggerList } from '@/components/motion/StaggerList';
import type { SourceDoc } from '@/types/agent';
import { extTone, sourceLabel } from '@/lib/sourceLabel';
import { FileTypeIcon } from '@/components/chunks/FileTypeIcon';
import { attachSources, deleteSource, fetchSources, ingestSource, setSourceEnabled } from '@/features/sources/api/sources';
import { confirmDialog } from '@/components/overlays/ConfirmHost';
import { toast } from '@/components/overlays/ToastHost';
import { Button } from '@/components/ui/button';

const SUPPORTED = /\.(pdf|png|jpg|jpeg|bmp|gif|webp|docx|md|markdown|txt)$/i;

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export interface SourcesPanelHandle {
  /** 传给后端的启用来源列表，元素是 docId */
  getEnabledSources: () => string[] | undefined;
  summary: () => { total: number; enabled: number } | null;
  /** 当前项目下的全部来源，供输入框 `@` 引用用 */
  list: () => SourceDoc[];
  enabledDocIds: () => string[];
  addSources: (docIds: string[]) => Promise<void>;
  /** 外部重索引改变 docId/版本后刷新来源列表。 */
  refresh: () => Promise<void>;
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
export const SourcesPanel = forwardRef<
  SourcesPanelHandle,
  { projectId: string; onChange: () => void; onPreview: (doc: SourceDoc) => void }
>(function SourcesPanel({ projectId, onChange, onPreview }, ref) {
  const [docs, setDocs] = useState<SourceDoc[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [deletingSource, setDeletingSource] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const docsRef = useRef(docs);
  docsRef.current = docs;

  async function refresh(): Promise<void> {
    setLoading(true);
    try {
      setDocs(await fetchSources(projectId));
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
  }, [projectId]);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    onChangeRef.current();
  }, [docs]);

  async function upload(file: File): Promise<void> {
    if (!SUPPORTED.test(file.name)) {
      toast('仅支持 pdf / png / jpg / jpeg / bmp / gif / webp / docx / md / markdown / txt', 'err');
      return;
    }
    toast(`正在解析并入库「${file.name}」…（含向量化）`);
    setUploading(true);
    try {
      const { filename, chunks, skipped, duplicateOf } = await ingestSource(projectId, file);
      if (skipped) {
        toast(
          duplicateOf && duplicateOf !== filename
            ? `「${filename}」与已入库的「${duplicateOf}」内容相同，已跳过`
            : `「${filename}」内容未变化，已跳过重复入库`,
          'ok',
        );
      } else {
        toast(`已入库「${filename}」，共 ${chunks} 个分块`, 'ok');
      }
      await refresh();
    } catch (err) {
      toast(`入库失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setUploading(false);
    }
  }

  async function remove(doc: SourceDoc): Promise<void> {
    const label = sourceLabel(doc);
    const ok = await confirmDialog({
      title: '删除这个来源？',
      body: doc.sourceProjectId === projectId
        ? `将从知识库中彻底删除「<b>${label}</b>」的全部分块，且<b>无法恢复</b>。这不影响已经导入到编辑器正文里的内容。`
        : `将把共享来源「<b>${label}</b>」从当前项目移除；公共库中的原始文档不会被删除。`,
      okLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    setDeletingSource(doc.docId);
    try {
      await deleteSource(projectId, doc.docId);
      toast(`已删除「${label}」`, 'ok');
      await refresh();
    } catch (err) {
      toast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setDeletingSource(null);
    }
  }

  async function toggle(docId: string, on: boolean): Promise<void> {
    if (updating) return;
    setUpdating(true);
    setDocs((current) => current.map((doc) => (doc.docId === docId ? { ...doc, enabled: on } : doc)));
    try {
      await setSourceEnabled(projectId, docId, on);
    } catch (err) {
      setDocs((current) => current.map((doc) => (doc.docId === docId ? { ...doc, enabled: !on } : doc)));
      toast(`更新来源状态失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setUpdating(false);
    }
  }

  async function toggleAll(): Promise<void> {
    if (updating) return;
    setUpdating(true);
    const turnOn = !docsRef.current.every((d) => d.enabled);
    setDocs((current) => current.map((doc) => ({ ...doc, enabled: turnOn })));
    try {
      await Promise.all(docsRef.current.map((doc) => setSourceEnabled(projectId, doc.docId, turnOn)));
    } catch (err) {
      toast(`批量更新来源状态失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      // 批量请求可能只成功一部分，重新读取服务端状态才能避免 UI 与实际检索范围分叉。
      await refresh();
      setUpdating(false);
    }
  }

  useImperativeHandle(
    ref,
    () => ({
      getEnabledSources: () => {
        return docsRef.current.filter((d) => d.enabled).map((d) => d.docId);
      },
      summary: () => {
        if (docsRef.current.length === 0) return null;
        const enabled = docsRef.current.filter((d) => d.enabled).length;
        return { total: docsRef.current.length, enabled };
      },
      list: () => docsRef.current,
      enabledDocIds: () => docsRef.current.filter((d) => d.enabled).map((d) => d.docId),
      addSources: async (docIds: string[]) => {
        if (docIds.length === 0) return;
        await attachSources(projectId, docIds);
        await refresh();
      },
      refresh,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId],
  );

  const enabledCount = docs.filter((d) => d.enabled).length;
  const countTone = docs.length === 0 ? '' : enabledCount === 0 ? 'text-ed-warn bg-ed-warn-bg border-[rgba(183,121,31,0.26)]' : enabledCount < docs.length ? 'text-ed-primary bg-ed-primary-soft border-[rgba(91,91,214,0.24)]' : 'text-ed-success bg-ed-success-bg border-[rgba(23,147,107,0.22)]';

  return (
    <section className="sources-panel ed-scroll flex flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 pb-3.5 pt-3">
      <div className="flex items-center gap-2.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-ed-text-secondary hover:bg-ed-primary-tint"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          {uploading ? (
            <CircleNotchIcon data-icon="inline-start" className="h-4 w-4 animate-spin" />
          ) : (
            <PlusIcon data-icon="inline-start" className="h-4 w-4" />
          )}
          {uploading ? '正在入库…' : '添加来源'}
        </Button>
        <span className="flex-1" />
        {docs.length > 0 && (
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-[3px] text-[11.5px] font-bold tabular-nums ${countTone}`}>
            {enabledCount}/{docs.length} 已启用
          </span>
        )}
      </div>
      <p className="flex items-center gap-1.5 text-[11.5px] leading-normal text-ed-text-faint">勾选的来源参与 Agent 检索，未勾选会被排除</p>

      {docs.length > 0 && (
        <label className="select-all flex cursor-pointer items-center gap-[9px] rounded-lg border border-dashed border-ed-border-strong bg-ed-panel-soft px-2.5 py-2 transition-colors hover:border-[rgba(91,91,214,0.45)] hover:bg-[#f6f6fd] select-none">
          <Checkbox
            checked={enabledCount === docs.length}
            indeterminate={enabledCount > 0 && enabledCount < docs.length}
            disabled={updating}
            onChange={() => void toggleAll()}
            ariaLabel="全选来源"
          />
          <span className={`text-xs font-semibold ${enabledCount > 0 ? 'text-ed-primary' : 'text-ed-text-secondary'}`}>全选</span>
        </label>
      )}

      <StaggerList className="flex flex-col gap-1.5">
        {loading && docs.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 rounded-lg border border-dashed border-ed-border bg-ed-panel-soft px-4.5 py-7 text-center text-[12.5px] leading-[1.7] text-ed-text-faint">
            <CircleNotchIcon className="h-5 w-5 animate-spin text-ed-primary" />
            正在加载来源列表…
          </div>
        ) : docs.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 rounded-lg border border-dashed border-ed-border bg-ed-panel-soft px-4.5 py-7 text-center text-[12.5px] leading-[1.7] text-ed-text-faint">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-ed-primary-tint text-ed-primary">
              <FolderOpenIcon className="h-5 w-5" />
            </span>
            还没有已入库的文档，点击上方「添加来源」导入。
          </div>
        ) : (
          docs.map((doc) => {
            const on = doc.enabled;
            // 展示走文件名（后端关联查出来的），标识与操作一律用 docId
            const label = sourceLabel(doc);
            return (
              <StaggerItem
                key={doc.docId}
                className={`source-row group flex cursor-pointer items-center gap-2.5 rounded-lg border border-ed-border px-2.5 py-[9px] transition-all duration-200 ease-out hover:-translate-y-px hover:border-ed-border-strong hover:shadow-[0_6px_18px_rgba(24,30,60,0.08)] ${on ? 'bg-ed-panel' : 'bg-ed-panel-soft'}`}
                onClick={() => onPreview(doc)}
              >
                <span onClick={(e) => e.stopPropagation()}>
                  <Checkbox checked={on} disabled={updating} onChange={(v) => void toggle(doc.docId, v)} ariaLabel={`启用「${label}」参与检索`} />
                </span>
                <span aria-hidden className={`flex h-[34px] w-[34px] flex-none select-none items-center justify-center rounded-lg transition-transform duration-200 ease-out group-hover:scale-105 ${extTone(label)}`}>
                  <FileTypeIcon filename={label} className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1" title="点击预览内容">
                  <div className={`overflow-hidden text-ellipsis whitespace-nowrap text-[12.5px] font-semibold transition-colors ${on ? 'text-ed-text group-hover:text-ed-primary' : 'text-ed-text-faint'}`} title={label}>
                    {label}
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
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="flex-none text-ed-text-faint hover:bg-ed-primary-soft hover:text-ed-primary"
                  title="查看源文件"
                  aria-label="查看源文件"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onPreview(doc);
                  }}
                >
                  <EyeIcon />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="flex-none text-ed-text-faint hover:bg-ed-danger-bg hover:text-ed-danger"
                  title={deletingSource === doc.docId ? '正在删除…' : '删除来源'}
                  aria-label={deletingSource === doc.docId ? '正在删除…' : '删除来源'}
                  disabled={deletingSource === doc.docId}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void remove(doc);
                  }}
                >
                  {deletingSource === doc.docId ? <CircleNotchIcon className="animate-spin" /> : <TrashIcon />}
                </Button>
              </StaggerItem>
            );
          })
        )}
      </StaggerList>

      <input
        ref={fileInputRef}
        type="file"
        hidden
        accept=".pdf,.png,.jpg,.jpeg,.bmp,.gif,.webp,.docx,.md,.markdown,.txt"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void upload(file);
        }}
      />
    </section>
  );
});
