import { useEffect, useRef, useState } from "react";
import type { PreviewChunk } from "@/features/sources/api/sources";
import { fetchSourceChunks } from "@/features/sources/api/sources";
import { sourceLabel } from "@/lib/sourceLabel";
import { toast } from "@/components/overlays/ToastHost";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * 「来源」面板点击文件名弹出的只读预览：把该来源的全部分块按标题分组展示。
 * 不做无损拼接——chunk 之间存在字符级重叠，按标题分组、chunk 逐条堆叠更诚实。
 */
export function SourcePreviewModal({
  source,
  projectId,
  onClose,
}: {
  /** 预览目标：docId 用来取分块，filename 只用来显示标题 */
  source: { docId: string; filename: string } | null;
  projectId: string;
  onClose: () => void;
}) {
  const [chunks, setChunks] = useState<PreviewChunk[] | null>(null);
  const requestId = useRef(0);

  const label = source ? sourceLabel(source) : "";

  useEffect(() => {
    if (!source) return;
    setChunks(null);
    const myId = ++requestId.current;
    void (async () => {
      try {
        const chunks = await fetchSourceChunks(projectId, source.docId);
        if (requestId.current !== myId) return;
        setChunks(chunks);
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
  }, [source?.docId]);

  const groups: Array<{ heading: string; items: PreviewChunk[] }> = [];
  for (const chunk of chunks ?? []) {
    const last = groups[groups.length - 1];
    if (last && last.heading === chunk.heading) last.items.push(chunk);
    else groups.push({ heading: chunk.heading, items: [chunk] });
  }

  return (
    <Dialog open={source != null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[82vh] w-[min(760px,92vw)] flex-col overflow-hidden sm:max-w-[min(760px,92vw)]">
        <DialogHeader>
          <DialogTitle className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap pr-6">
            {label}
          </DialogTitle>
        </DialogHeader>
        <div className="ed-scroll flex-1 overflow-y-auto px-0.5">
          {chunks === null ? (
            <div className="py-[30px] text-center text-[13px] text-ed-text-faint">
              正在加载「{label}」…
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
      </DialogContent>
    </Dialog>
  );
}
