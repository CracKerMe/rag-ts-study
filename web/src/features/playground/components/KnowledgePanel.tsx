import { useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import {
  ArrowClockwiseIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  EyeIcon,
  FileTextIcon,
  SkipForwardIcon,
  TrashIcon,
  XCircleIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { PlaygroundSource } from '@/features/playground/api/playground';
import { SUPPORTED_ACCEPT, SUPPORTED_LABEL_SHORT } from '@/lib/supportedFiles';
import type { UploadItem } from '@/features/playground/hooks/usePlaygroundSources';
import { StaggerItem, StaggerList } from '@/components/motion/StaggerList';
import { FileTypeIcon } from '@/components/chunks/FileTypeIcon';
import { extTone, sourceLabel } from '@/lib/sourceLabel';
import { confirmDialog } from '@/components/overlays/ConfirmHost';

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function QueueRow({ item, onRetry, onDismiss }: { item: UploadItem; onRetry: () => void; onDismiss: () => void }) {
  const tone =
    item.status === 'error'
      ? 'bg-ed-danger-bg text-ed-danger'
      : item.status === 'done' || item.status === 'skipped'
        ? 'bg-ed-success-bg text-ed-success'
        : 'bg-ed-primary-tint text-ed-primary';

  const text =
    item.status === 'pending'
      ? '排队中…'
      : item.status === 'uploading'
        ? '正在解析并向量化…'
        : item.status === 'done'
          ? `已入库，共 ${item.chunks} 个分块`
          : item.status === 'skipped'
            ? item.duplicateOf && item.duplicateOf !== item.filename
              ? `与已入库的「${item.duplicateOf}」内容相同，已跳过`
              : '内容未变化，已跳过'
            : item.message;

  return (
    <div className={`flex items-start gap-2 rounded-lg px-2.5 py-2 text-[12px] ${tone}`} role="status">
      <span className="mt-px flex-none">
        {item.status === 'uploading' || item.status === 'pending' ? (
          <CircleNotchIcon className={`size-3.5 ${item.status === 'uploading' ? 'animate-spin' : 'opacity-60'}`} />
        ) : item.status === 'done' ? (
          <CheckCircleIcon className="size-3.5" />
        ) : item.status === 'skipped' ? (
          <SkipForwardIcon className="size-3.5" />
        ) : (
          <XCircleIcon className="size-3.5" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold" title={item.filename}>
          {item.filename}
        </span>
        <span className="block leading-relaxed opacity-90">{text}</span>
      </span>
      {item.status === 'error' && (
        <>
          <button type="button" onClick={onRetry} title="重试" className="flex-none rounded p-0.5 text-[12px] hover:bg-black/5">
            <ArrowClockwiseIcon className="size-3.5" />
          </button>
          <button type="button" onClick={onDismiss} title="忽略" className="flex-none rounded p-0.5 text-[12px] hover:bg-black/5">
            <XIcon className="size-3.5" />
          </button>
        </>
      )}
    </div>
  );
}

function SourceRow({
  source,
  enabled,
  onToggle,
  onPreview,
  onDelete,
}: {
  source: PlaygroundSource;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  onPreview: () => void;
  onDelete: () => void;
}) {
  const label = sourceLabel(source);
  return (
    <div
      className={`group/source flex items-center gap-2 rounded-lg border border-transparent px-2 py-2 transition-colors hover:border-ed-border hover:bg-ed-panel-soft ${
        enabled ? '' : 'opacity-55'
      }`}
    >
      <input
        type="checkbox"
        checked={enabled}
        onChange={(event) => onToggle(event.target.checked)}
        aria-label={`${enabled ? '停用' : '启用'}「${label}」`}
        className="size-[15px] flex-none cursor-pointer accent-ed-primary"
      />
      <span aria-hidden className={`grid size-6 flex-none place-items-center rounded-md ${extTone(label)}`}>
        <FileTypeIcon filename={label} className="size-3.5" />
      </span>
      <button
        type="button"
        onClick={onPreview}
        className="min-w-0 flex-1 text-[12px] text-left"
        title={`预览「${label}」的全部分块`}
      >
        <span className="block truncate text-[12.5px] font-medium text-ed-text transition-colors group-hover/source:text-ed-primary">
          {label}
        </span>
        <span className="block text-[10.5px] tabular-nums text-ed-text-faint">
          {source.chunks} 块 · {formatDate(source.updatedAt ?? source.createdAt)}
          {source.version > 1 ? ` · v${source.version}` : ''}
        </span>
      </button>
      <span className="flex flex-none gap-0.5 opacity-0 transition-opacity group-hover/source:opacity-100 focus-within:opacity-100">
        <button
          type="button"
          onClick={onPreview}
          title="预览分块"
          className="rounded-md p-1 text-[12px] text-ed-text-faint transition-colors hover:bg-ed-panel-sunk hover:text-ed-text"
        >
          <EyeIcon className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onDelete}
          title="从知识库删除"
          className="rounded-md p-1 text-[12px] text-ed-text-faint transition-colors hover:bg-ed-danger-bg hover:text-ed-danger"
        >
          <TrashIcon className="size-3.5" />
        </button>
      </span>
    </div>
  );
}

/**
 * 左栏知识库：上传区 + 上传队列 + 文档列表。
 * 在这之前，Playground 上传完的文档没有任何界面能看见、能停用、能删除。
 */
export function KnowledgePanel({
  sources,
  loading,
  queue,
  disabledSet,
  onUpload,
  onRetry,
  onDismiss,
  onToggle,
  onToggleAll,
  onDelete,
  onPreview,
}: {
  sources: PlaygroundSource[];
  loading: boolean;
  queue: UploadItem[];
  disabledSet: Set<string>;
  onUpload: (files: File[]) => void;
  onRetry: (id: number) => void;
  onDismiss: (id: number) => void;
  onToggle: (docId: string, enabled: boolean) => void;
  onToggleAll: (enabled: boolean) => void;
  onDelete: (docId: string) => void;
  onPreview: (source: { docId: string; filename: string }) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const enabledCount = sources.filter((source) => !disabledSet.has(source.docId)).length;

  function choose(event: ChangeEvent<HTMLInputElement>) {
    onUpload([...(event.target.files ?? [])]);
    event.target.value = '';
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    onUpload([...(event.dataTransfer.files ?? [])]);
  }

  async function remove(source: PlaygroundSource) {
    const label = sourceLabel(source);
    const ok = await confirmDialog({
      title: '删除来源',
      body: `将从知识库中永久删除「${label}」的 ${source.chunks} 个分块，之后的提问不再召回它。`,
      okLabel: '删除',
      danger: true,
    });
    if (ok) onDelete(source.docId);
  }

  return (
    <div className="flex flex-col gap-3">
      <div
        className={`group cursor-pointer rounded-lg border-2 border-dashed px-4 py-6 text-center transition-all duration-200 ease-out ${
          dragging
            ? 'scale-[1.01] border-ed-primary bg-ed-primary-tint shadow-[0_8px_24px_rgba(91,84,214,0.12)]'
            : 'border-ed-border-strong bg-ed-panel hover:border-ed-primary/60 hover:bg-ed-primary-tint/40'
        }`}
        onClick={() => fileInput.current?.click()}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          event.preventDefault();
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={drop}
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') fileInput.current?.click();
        }}
      >
        <FileTextIcon className="mx-auto mb-2 size-7 text-ed-text-faint transition-transform duration-200 ease-out group-hover:-translate-y-0.5 group-hover:text-ed-primary" />
        <div className="text-[13.5px] font-semibold text-ed-text">点击或拖拽文档</div>
        <div className="mt-1 text-[11.5px] leading-relaxed text-ed-text-secondary">
          支持多选 · {SUPPORTED_LABEL_SHORT}
          <br />
          单个文件 ≤ 50MB
        </div>
      </div>
      <input ref={fileInput} type="file" multiple accept={SUPPORTED_ACCEPT} hidden onChange={choose} />

      {queue.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {queue.map((item) => (
            <QueueRow key={item.id} item={item} onRetry={() => onRetry(item.id)} onDismiss={() => onDismiss(item.id)} />
          ))}
        </div>
      )}

      <div className="flex flex-col overflow-hidden rounded-lg border border-ed-border bg-ed-panel">
        <div className="flex items-center gap-2 border-b border-ed-border px-3 py-2.5">
          <span className="text-[12.5px] font-semibold text-ed-text">
            知识库
            {sources.length > 0 && (
              <span className="ml-1.5 font-normal tabular-nums text-ed-text-faint">
                {enabledCount}/{sources.length} 启用
              </span>
            )}
          </span>
          {sources.length > 1 && (
            <button
              type="button"
              onClick={() => onToggleAll(enabledCount !== sources.length)}
              className="ml-auto rounded-md px-1.5 py-0.5 text-[11px] text-ed-text-faint transition-colors hover:bg-ed-panel-sunk hover:text-ed-text"
            >
              {enabledCount === sources.length ? '全部停用' : '全部启用'}
            </button>
          )}
        </div>
        <div className="ed-scroll max-h-[46vh] overflow-y-auto p-1.5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-ed-text-faint">
              <CircleNotchIcon className="size-3.5 animate-spin" />
              正在加载…
            </div>
          ) : sources.length === 0 ? (
            <div className="px-3 py-8 text-center text-[12px] leading-relaxed text-ed-text-faint">
              还没有任何文档。
              <br />
              上传一份后就能开始提问。
            </div>
          ) : (
            <StaggerList className="flex flex-col">
              {sources.map((source) => (
                <StaggerItem key={source.docId}>
                  <SourceRow
                    source={source}
                    enabled={!disabledSet.has(source.docId)}
                    onToggle={(enabled) => onToggle(source.docId, enabled)}
                    onPreview={() => onPreview({ docId: source.docId, filename: source.filename })}
                    onDelete={() => void remove(source)}
                  />
                </StaggerItem>
              ))}
            </StaggerList>
          )}
        </div>
        {sources.length > 0 && enabledCount === 0 && (
          <div className="border-t border-ed-border bg-ed-warn-bg px-3 py-2 text-[11.5px] leading-relaxed text-ed-warn">
            全部来源已停用，提问将不会检索任何内容。
          </div>
        )}
      </div>
    </div>
  );
}
