import { useEffect, useRef, useState } from "react";
import type { PreviewChunk, PreviewChunkPage } from "@/features/sources/api/sources";
import { fetchSourceChunks } from "@/features/sources/api/sources";
import { sourceLabel } from "@/lib/sourceLabel";
import { ChunkCard } from "@/components/chunks/ChunkCard";
import { toast } from "@/components/overlays/ToastHost";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const PREVIEW_PAGE_SIZE = 50;

/**
 * 「来源」面板点击文件名弹出的只读预览：把该来源的分块按页展示，便于大文件逐步加载。
 * 不做无损拼接——chunk 之间存在字符级重叠，逐条堆叠比拼接更诚实。
 */
export function SourcePreviewModal({
  source,
  projectId,
  onClose,
  fetchChunks,
}: {
  /** 预览目标：docId 用来取分块，filename 只用来显示标题 */
  source: { docId: string; filename: string } | null;
  projectId: string;
  onClose: () => void;
  /**
   * 自定义取数。Playground 的公共库桶没有项目路由（requireProject 会判 404），
   * 需要走 /sources/:docId/chunks，故把取数做成可注入；缺省仍是项目版。
   */
  fetchChunks?: (docId: string, page?: number, pageSize?: number) => Promise<PreviewChunkPage>;
}) {
  const [chunks, setChunks] = useState<PreviewChunk[] | null>(null);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [page, setPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const requestId = useRef(0);

  const label = source ? sourceLabel(source) : "";

  useEffect(() => {
    if (!source) return;
    setChunks(null);
    setTotal(0);
    setHasMore(false);
    setPage(1);
    setLoadingMore(false);

    const myId = ++requestId.current;
    void (async () => {
      try {
        const result = await (fetchChunks
          ? fetchChunks(source.docId, 1, PREVIEW_PAGE_SIZE)
          : fetchSourceChunks(projectId, source.docId, 1, PREVIEW_PAGE_SIZE));
        if (requestId.current !== myId) return;
        setChunks(result.chunks);
        setTotal(result.total);
        setHasMore(result.hasMore);
        setPage(result.page);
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

  const loadMore = async () => {
    if (!source || loadingMore || !hasMore) return;
    setLoadingMore(true);
    const nextPage = page + 1;
    const myId = ++requestId.current;
    try {
      const result = await (fetchChunks
        ? fetchChunks(source.docId, nextPage, PREVIEW_PAGE_SIZE)
        : fetchSourceChunks(projectId, source.docId, nextPage, PREVIEW_PAGE_SIZE));
      if (requestId.current !== myId) return;
      setChunks((prev) => [...(prev ?? []), ...result.chunks]);
      setTotal(result.total);
      setHasMore(result.hasMore);
      setPage(result.page);
    } catch (err) {
      if (requestId.current !== myId) return;
      toast(
        `加载更多来源内容失败：${err instanceof Error ? err.message : String(err)}`,
        "err",
      );
    } finally {
      if (requestId.current === myId) setLoadingMore(false);
    }
  };

  return (
    <Dialog open={source != null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[82vh] w-[min(760px,92vw)] flex-col overflow-hidden sm:max-w-[min(760px,92vw)]">
        <DialogHeader>
          <DialogTitle className="flex min-w-0 items-center gap-2 pr-6">
            <span className="overflow-hidden text-ellipsis whitespace-nowrap">{label}</span>
            {total > 0 && (
              <span className="flex-none rounded-full bg-ed-panel-sunk px-2 py-0.5 text-[11.5px] font-bold tabular-nums text-ed-text-faint">
                {chunks ? `${chunks.length}/${total}` : total}
              </span>
            )}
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
            <div className="flex flex-col gap-2.5 pb-1">
              {chunks.map((chunk: PreviewChunk, ci) => (
                <ChunkCard
                  key={`${chunk.chunkIndex}-${ci}`}
                  title={chunk.heading || "正文"}
                  text={chunk.text}
                  source={{ filename: label }}
                />
              ))}
              {hasMore && (
                <button
                  type="button"
                  className="mt-2 rounded-md border border-ed-border bg-ed-panel px-3 py-2 text-center text-[12px] font-medium text-ed-text hover:border-ed-border-strong"
                  onClick={loadMore}
                  disabled={loadingMore}
                >
                  {loadingMore ? "正在加载更多…" : `加载更多（${Math.min(chunks.length + PREVIEW_PAGE_SIZE, total)} / ${total}）`}
                </button>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
