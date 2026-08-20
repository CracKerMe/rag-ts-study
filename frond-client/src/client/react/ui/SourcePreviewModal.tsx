import { useEffect, useRef, useState } from "react";
import { toast } from "./ToastHost.js";
import { useDocumentEvent } from "../hooks/useDocumentEvent.js";

interface PreviewChunk {
  chunkIndex: number;
  heading: string;
  text: string;
}

/**
 * 「来源」面板点击文件名弹出的只读预览：把该来源的全部分块按标题分组展示。
 * 不做无损拼接——chunk 之间存在字符级重叠，按标题分组、chunk 逐条堆叠更诚实。
 */
export function SourcePreviewModal({
  source,
  onClose,
}: {
  source: string | null;
  onClose: () => void;
}) {
  const [chunks, setChunks] = useState<PreviewChunk[] | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    if (!source) return;
    setChunks(null);
    returnFocus.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const myId = ++requestId.current;
    void (async () => {
      try {
        const res = await fetch(
          `/sources/${encodeURIComponent(source)}/chunks`,
        );
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          chunks?: PreviewChunk[];
        };
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (requestId.current !== myId) return;
        setChunks(data.chunks ?? []);
      } catch (err) {
        if (requestId.current !== myId) return;
        toast(
          `加载来源内容失败：${err instanceof Error ? err.message : String(err)}`,
          "err",
        );
        onClose();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };
  useDocumentEvent("keydown", onKey, { capture: true });

  useEffect(() => {
    if (!source) returnFocus.current?.focus?.();
  }, [source]);

  if (!source) return null;

  const groups: Array<{ heading: string; items: PreviewChunk[] }> = [];
  for (const chunk of chunks ?? []) {
    const last = groups[groups.length - 1];
    if (last && last.heading === chunk.heading) last.items.push(chunk);
    else groups.push({ heading: chunk.heading, items: [chunk] });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="source-preview-title"
      className="fixed inset-0 z-[500] flex items-center justify-center bg-[rgba(20,24,40,0.38)] p-5 backdrop-blur-[3px] animate-[fade_0.16s_ease_both]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[82vh] w-[min(760px,92vw)] flex-col overflow-hidden rounded-2xl border border-ed-border bg-ed-panel shadow-ed-lg animate-[pop_0.2s_cubic-bezier(0.2,0.8,0.3,1)_both]">
        <div className="flex flex-none items-center gap-3 border-b border-ed-border px-[18px] py-4">
          <h2
            id="source-preview-title"
            className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-[15px] font-bold text-ed-text"
          >
            {source}
          </h2>
          <button
            ref={closeRef}
            type="button"
            className="btn ghost rounded-lg border border-transparent bg-transparent px-2.5 py-1 text-ed-text-secondary transition-colors hover:bg-ed-primary-tint"
            aria-label="关闭预览"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <div className="ed-scroll flex-1 overflow-y-auto px-[22px] py-4">
          {chunks === null ? (
            <div className="py-[30px] text-center text-[13px] text-ed-text-faint">
              正在加载「{source}」…
            </div>
          ) : chunks.length === 0 ? (
            <div className="py-[30px] text-center text-[13px] text-ed-text-faint">
              这个来源没有可展示的内容。
            </div>
          ) : (
            groups.map((group, gi) => (
              <div key={gi} className={gi > 0 ? "mt-[18px]" : ""}>
                <div className="mb-2 text-[13.5px] font-bold text-ed-text">
                  {group.heading || "正文"}
                </div>
                {group.items.map((chunk, ci) => (
                  <div
                    key={ci}
                    className={`whitespace-pre-wrap break-words py-2.5 text-[13px] leading-[1.75] text-ed-text-secondary ${ci > 0 ? "border-t border-dashed border-ed-border" : ""}`}
                  >
                    {chunk.text}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
