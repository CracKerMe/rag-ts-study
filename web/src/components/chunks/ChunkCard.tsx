import type { ReactNode } from 'react';
import { ArrowSquareOutIcon, TextAlignLeftIcon } from '@phosphor-icons/react';
import { extTone } from '@/lib/sourceLabel';
import { FileTypeIcon } from '@/components/chunks/FileTypeIcon';

/**
 * 统一的「分块卡片」展示：标题行（图标 + 标题 + 字符数）、正文摘录、来源徽标。
 * 来源预览、Agent 参考来源、Playground 参考来源共用这一套卡片样式。
 */
export function ChunkCard({
  title,
  text,
  source,
  meta,
  className = '',
}: {
  title: string;
  text: string;
  source: { filename: string; onClick?: () => void };
  /** 追加在来源徽标后面的自定义内容（如相似度、过期提示） */
  meta?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`chunk-card flex flex-col overflow-hidden rounded-2xl border border-ed-border bg-ed-panel shadow-[0_1px_2px_rgba(24,30,60,0.04)] transition-all duration-200 ease-out hover:-translate-y-px hover:border-ed-border-strong hover:shadow-[0_8px_20px_rgba(24,30,60,0.08)] ${className}`}
    >
      <div className="flex items-center gap-2 px-3.5 py-3">
        <TextAlignLeftIcon className="h-4 w-4 flex-none text-ed-text-faint" />
        <div className="min-w-0 flex-1 truncate text-[13.5px] font-bold text-ed-text" title={title}>
          {title}
        </div>
        <div className="flex-none whitespace-nowrap text-[11.5px] tabular-nums text-ed-text-faint">{text.length} 字符</div>
      </div>
      <div className="border-t border-ed-border" />
      <div className="ed-scroll max-h-[5.6em] overflow-y-auto break-words px-3.5 py-3 text-[13px] leading-[1.3] text-ed-text-secondary">{text}</div>
      <div className="flex flex-wrap items-center gap-2 px-3.5 pb-3.5">
        <button
          type="button"
          disabled={!source.onClick}
          onClick={source.onClick}
          className={`inline-flex max-w-full items-center gap-1.5 rounded-full border border-ed-border bg-ed-panel-soft px-2.5 py-1 text-[11.5px] font-medium text-ed-text-secondary transition-colors ${
            source.onClick ? 'cursor-pointer hover:border-ed-primary/50 hover:bg-ed-primary-tint hover:text-ed-primary' : 'cursor-default'
          }`}
        >
          <span aria-hidden className={`grid h-4 w-4 flex-none place-items-center rounded ${extTone(source.filename)}`}>
            <FileTypeIcon filename={source.filename} className="h-3 w-3" />
          </span>
          <span className="min-w-0 truncate">{source.filename}</span>
          {source.onClick && <ArrowSquareOutIcon className="h-3 w-3 flex-none" />}
        </button>
        {meta}
      </div>
    </div>
  );
}
