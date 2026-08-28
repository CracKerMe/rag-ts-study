import { useEffect, useRef, useState } from 'react';
import type { SourceChunk } from '@/types/agent';
import { ChunkCard } from '@/components/chunks/ChunkCard';
import { sourceLabel } from '@/lib/sourceLabel';

/**
 * 一轮回答的参考来源。回答正文里的 [n] 角标点击后会调用 focusIndex 定位到这里的第 n 条：
 * 「模型说的这句话出自哪」是 RAG 里最该一键可查的东西。
 */
export function AnswerSources({
  sources,
  focusIndex,
  onFocusHandled,
  onPreview,
}: {
  sources: SourceChunk[];
  /** 外部要求聚焦的来源序号（1 起）；null 表示无 */
  focusIndex: number | null;
  onFocusHandled: () => void;
  onPreview: (source: { docId: string; filename: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState<number | null>(null);
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusIndex === null) return;
    setOpen(true);
    setHighlighted(focusIndex);
    // 展开是同步 state，DOM 要等这一帧渲染完才存在，所以滚动放到下一帧
    const frame = requestAnimationFrame(() => {
      container.current?.querySelector(`[data-source-index="${focusIndex}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    const timer = window.setTimeout(() => setHighlighted(null), 1600);
    onFocusHandled();
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusIndex]);

  return (
    <div className="mt-2 w-full text-xs text-ed-text-secondary">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="cursor-pointer select-none font-semibold text-ed-text-secondary transition-colors hover:text-ed-text"
      >
        参考来源（{sources.length}）{open ? ' ▾' : ' ▸'}
      </button>
      {open && (
        <div className="mt-2 flex flex-col gap-2" ref={container}>
          {sources.map((source, index) => {
            const metric =
              typeof source.score === 'number'
                ? `得分 ${source.score.toFixed(4)}`
                : `距离 ${typeof source.distance === 'number' ? source.distance.toFixed(4) : (source.distance ?? '-')}`;
            return (
              <div
                key={`${source.docId}-${source.chunkIndex}-${index}`}
                data-source-index={index + 1}
                className={`rounded-2xl transition-shadow duration-300 ${
                  highlighted === index + 1 ? 'ring-2 ring-ed-primary ring-offset-2 ring-offset-ed-panel' : ''
                }`}
              >
                <ChunkCard
                  title={`[${index + 1}] 块 ${source.chunkIndex ?? '-'}`}
                  text={source.text}
                  source={{
                    filename: sourceLabel(source),
                    onClick: () => onPreview({ docId: source.docId, filename: source.filename }),
                  }}
                  meta={
                    <>
                      <span className="whitespace-nowrap text-[11px] tabular-nums text-ed-text-faint">{metric}</span>
                      {typeof source.sourceVersion === 'number' && source.sourceVersion > 1 && (
                        <span className="whitespace-nowrap rounded-full bg-ed-panel-sunk px-2 py-0.5 text-[10.5px] font-medium text-ed-text-faint">
                          v{source.sourceVersion}
                        </span>
                      )}
                      {source.stale && (
                        <span className="whitespace-nowrap rounded-full bg-ed-warn-bg px-2 py-0.5 text-[10.5px] font-medium text-ed-warn">
                          来源已更新
                        </span>
                      )}
                    </>
                  }
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
