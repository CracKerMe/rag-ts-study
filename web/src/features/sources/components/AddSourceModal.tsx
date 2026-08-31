import { useEffect, useRef, useState } from "react";
import { TrashIcon } from "@phosphor-icons/react";
import { motion } from "framer-motion";
import {
  StaggerItem,
  StaggerList,
  staggerItemVariants,
} from "@/components/motion/StaggerList";
import type { SourceHit } from "@/types/agent";
import { sourceLabel } from "@/lib/sourceLabel";
import {
  fetchWebSearchEnabled,
  ingestSource,
  ingestWebSource,
  searchSources,
  searchWeb,
  type WebSearchHit,
  type WebSearchProvider,
} from "@/features/sources/api/sources";
import { toast } from "@/components/overlays/ToastHost";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Pane = "search" | "upload" | "web";

const SUPPORTED = /\.(pdf|png|jpg|jpeg|bmp|gif|webp|docx|md|markdown|txt)$/i;
const MAX_BYTES = 50 * 1024 * 1024;

interface PendingFile {
  key: string;
  file: File;
  checked: boolean;
  state: "idle" | "uploading" | "done" | "error";
  message: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 一条全网候选的入库状态，直接显示在结果行上（失败原因往往较长，弹 toast 看不全） */
type WebIngestState = {
  state: "ingesting" | "done" | "error";
  message: string;
};

/**
 * 「+ 添加来源」弹窗：检索召回 + 本地上传 + 全网检索三条入口，勾选后一并加入当前来源。
 */
/** 全网检索每页条数，「加载更多」按这个步长翻页 */
const WEB_PAGE_SIZE = 20;

export function AddSourceModal({
  open,
  projectId,
  enabledDocIds,
  onClose,
  onAdd,
}: {
  open: boolean;
  projectId: string;
  /** 当前已启用的来源，元素是 docId */
  enabledDocIds: () => string[];
  onClose: () => void;
  onAdd: (docIds: string[]) => void | Promise<void>;
}) {
  const [pane, setPane] = useState<Pane>("search");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SourceHit[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [enabled, setEnabled] = useState<Set<string>>(new Set());
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  // 全网检索：即使没有 API Key，后端默认也可以通过 DuckDuckGo 降级。
  const [webEnabled, setWebEnabled] = useState(false);
  const [webQuery, setWebQuery] = useState("");
  const [webFiletype, setWebFiletype] = useState<
    | ""
    | "pdf"
    | "doc"
    | "docx"
    | "ppt"
    | "pptx"
    | "xls"
    | "xlsx"
    | "txt"
    | "md"
    | "csv"
    | "json"
    | "xml"
    | "html"
  >("");
  const [webHits, setWebHits] = useState<WebSearchHit[]>([]);
  const [webNotice, setWebNotice] = useState("");
  const [webSearching, setWebSearching] = useState(false);
  // 翻页：nextOffset 是下一页要跳过的条数，hasMore 由后端按引擎的翻页能力给出
  const [webNextOffset, setWebNextOffset] = useState(0);
  // 首页命中的引擎，翻页时原样带回后端钉住，避免中途换引擎让 offset 错位
  const [webProvider, setWebProvider] = useState<WebSearchProvider | null>(null);
  const [webHasMore, setWebHasMore] = useState(false);
  const [webLoadingMore, setWebLoadingMore] = useState(false);
  const [pickedWebUrls, setPickedWebUrls] = useState<Set<string>>(new Set());
  const [webStatus, setWebStatus] = useState<Record<string, WebIngestState>>(
    {},
  );
  const pickedWebRef = useRef(pickedWebUrls);
  pickedWebRef.current = pickedWebUrls;
  const queryRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);
  filesRef.current = files;

  useEffect(() => {
    if (!open) return;
    setEnabled(new Set(enabledDocIds()));
    setHits([]);
    setPicked(new Set());
    setFiles([]);
    setSearching(false);
    setSubmitting(false);
    setQuery("");
    setPane("search");
    setWebQuery("");
    setWebFiletype("");
    setWebHits([]);
    setWebNotice("");
    setWebNextOffset(0);
    setWebProvider(null);
    setWebHasMore(false);
    setWebLoadingMore(false);
    setPickedWebUrls(new Set());
    setWebStatus({});
    void fetchWebSearchEnabled()
      .then(setWebEnabled)
      .catch(() => setWebEnabled(false));
    const t = setTimeout(() => queryRef.current?.focus(), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function close(): void {
    if (submitting) {
      toast("正在入库，请稍候…", "err");
      return;
    }
    onClose();
  }

  async function search(): Promise<void> {
    const q = query.trim();
    if (!q) {
      queryRef.current?.focus();
      return;
    }
    if (searching) return;
    setSearching(true);
    try {
      setHits(await searchSources(projectId, q));
    } catch (err) {
      toast(
        `检索失败：${err instanceof Error ? err.message : String(err)}`,
        "err",
      );
      setHits([]);
    } finally {
      setSearching(false);
    }
  }

  /** append=true 时是「加载更多」，把新一页拼到已有结果后面（按 URL 去重） */
  async function searchWebAction(append = false): Promise<void> {
    const q = webQuery.trim();
    if (!q || webSearching || webLoadingMore) return;
    const offset = append ? webNextOffset : 0;
    if (append) setWebLoadingMore(true);
    else {
      setWebSearching(true);
      setWebNotice("");
    }
    try {
      const outcome = await searchWeb(
        projectId,
        q,
        WEB_PAGE_SIZE,
        offset,
        webFiletype || undefined,
        append ? webProvider : null,
      );
      if (!append && outcome.localResults && outcome.localResults.length > 0) {
        setHits(outcome.localResults);
        setQuery(q);
        setWebHits([]);
        setWebNotice("");
        setWebNextOffset(0);
        setWebProvider(null);
        setWebHasMore(false);
        setPicked(new Set());
        setPane("search");
        toast(outcome.message || "已回退到本地知识库。");
        setPickedWebUrls(new Set());
        setWebStatus({});
        return;
      }

      if (append && outcome.results.length === 0) {
        setWebHasMore(false);
        toast("没有更多结果了。");
        return;
      }

      setWebHits((prev) => {
        if (!append) return outcome.results;
        // 同一引擎翻页也可能重复给出同一条链接，按 URL 去重
        const seen = new Set(prev.map((hit) => hit.url));
        return [
          ...prev,
          ...outcome.results.filter((hit) => !seen.has(hit.url)),
        ];
      });
      setWebNextOffset(offset + WEB_PAGE_SIZE);
      setWebHasMore(outcome.hasMore);
      if (!append) setWebProvider(outcome.provider);

      const labels = {
        tavily: "Tavily",
        brave: "Brave",
        searxng: "SearXNG",
        duckduckgo: "DuckDuckGo 无 Key 降级",
      } as const;
      const providerLabel = outcome.provider ? labels[outcome.provider] : "";
      setWebNotice(
        providerLabel
          ? `结果来自 ${providerLabel}${outcome.cached ? " · 已命中缓存" : ""}`
          : "",
      );

      if (!append) {
        // 换了一次搜索，上一批的勾选与状态都失效了
        setPickedWebUrls(new Set());
        setWebStatus({});
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (append) {
        // 翻页失败不清空已有结果，「加载更多」留着让用户重试同一页
        toast(`加载更多失败：${message}`, "err");
      } else {
        toast(`全网检索失败：${message}`, "err");
        setWebHits([]);
        setWebNotice("");
        setWebNextOffset(0);
        setWebProvider(null);
        setWebHasMore(false);
      }
    } finally {
      if (append) setWebLoadingMore(false);
      else setWebSearching(false);
    }
  }

  function addFiles(incoming: File[]): void {
    let rejected = 0;
    const next = [...filesRef.current];
    for (const file of incoming) {
      if (!SUPPORTED.test(file.name)) {
        rejected++;
        continue;
      }
      if (file.size > MAX_BYTES) {
        toast(`「${file.name}」超过 50MB，无法上传`, "err");
        continue;
      }
      if (
        next.some((f) => f.file.name === file.name && f.file.size === file.size)
      )
        continue;
      next.push({
        key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`,
        file,
        checked: true,
        state: "idle",
        message: "",
      });
    }
    if (rejected > 0)
      toast(
        `已忽略 ${rejected} 个不支持的文件（仅支持 pdf / png / jpg / jpeg / bmp / gif / webp / docx / md / markdown / txt）`,
        "err",
      );
    setFiles(next);
  }

  const pendingUploads = files.filter((f) => f.checked && f.state !== "done");

  async function submit(): Promise<void> {
    const uploads = filesRef.current.filter(
      (f) => f.checked && f.state !== "done",
    );
    const webUrls = [...pickedWebRef.current];
    const added = [...picked];
    if (added.length === 0 && uploads.length === 0 && webUrls.length === 0)
      return;

    setSubmitting(true);
    let failed = 0;
    for (const item of uploads) {
      setFiles((prev) =>
        prev.map((f) =>
          f.key === item.key ? { ...f, state: "uploading", message: "" } : f,
        ),
      );
      try {
        const { docId, filename, chunks, skipped, duplicateOf } =
          await ingestSource(projectId, item.file);
        const message = skipped
          ? duplicateOf && duplicateOf !== filename
            ? `已跳过 · 与「${duplicateOf}」内容相同`
            : `已跳过 · 内容未变化（${chunks} 块）`
          : `已入库 · ${chunks} 块`;
        setFiles((prev) =>
          prev.map((f) =>
            f.key === item.key ? { ...f, state: "done", message } : f,
          ),
        );
        added.push(docId);
      } catch (err) {
        failed++;
        const message = err instanceof Error ? err.message : String(err);
        setFiles((prev) =>
          prev.map((f) =>
            f.key === item.key ? { ...f, state: "error", message } : f,
          ),
        );
      }
    }

    // 全网候选：逐条抓取入库，成功/失败都写回该行的状态，失败的保持勾选便于重试
    for (const url of webUrls) {
      setWebStatus((prev) => ({
        ...prev,
        [url]: { state: "ingesting", message: "抓取中…" },
      }));
      try {
        const { filename, docId, chunks, skipped, duplicateOf } =
          await ingestWebSource(projectId, url);
        const message = skipped
          ? duplicateOf && duplicateOf !== filename
            ? `已跳过 · 与「${duplicateOf}」内容相同`
            : `已跳过 · 内容未变化（${chunks} 块）`
          : `已入库 · ${chunks} 块`;
        setWebStatus((prev) => ({
          ...prev,
          [url]: { state: "done", message },
        }));
        setPickedWebUrls((prev) => {
          const next = new Set(prev);
          next.delete(url);
          return next;
        });
        added.push(docId);
      } catch (err) {
        failed++;
        setWebStatus((prev) => ({
          ...prev,
          [url]: {
            state: "error",
            message: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    }
    setSubmitting(false);

    if (failed > 0) {
      toast(`${failed} 个来源入库失败，请查看列表`, "err");
      if (added.length > 0) {
        setEnabled((prev) => new Set([...prev, ...added]));
        setPicked(new Set());
        void onAdd(added);
      }
      return;
    }
    onClose();
    void onAdd(added);
  }

  const submitDisabled =
    submitting ||
    (picked.size === 0 &&
      pendingUploads.length === 0 &&
      pickedWebUrls.size === 0);
  const footerParts: string[] = [];
  if (picked.size > 0) footerParts.push(`已选 ${picked.size} 个召回来源`);
  if (pendingUploads.length > 0)
    footerParts.push(`${pendingUploads.length} 个待上传文件`);
  if (pickedWebUrls.size > 0)
    footerParts.push(`${pickedWebUrls.size} 个网页待抓取`);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="flex max-h-[82vh] w-[min(640px,92vw)] flex-col overflow-hidden sm:max-w-[min(640px,92vw)]">
        <DialogHeader>
          <DialogTitle>添加来源</DialogTitle>
        </DialogHeader>

        <Tabs
          value={pane}
          onValueChange={(v) => setPane(v as Pane)}
          className="min-h-0 flex-1 flex flex-col"
        >
          <TabsList className="w-full">
            <TabsTrigger value="search">检索召回</TabsTrigger>
            <TabsTrigger value="upload">本地上传</TabsTrigger>
            <TabsTrigger
              value="web"
              disabled={!webEnabled}
              title={webEnabled ? undefined : "全网搜索 provider 已全部关闭"}
            >
              全网检索
            </TabsTrigger>
          </TabsList>

          <TabsContent
            value="search"
            className="ed-scroll min-h-0 flex-1 overflow-y-auto"
          >
            <div>
              <div className="flex gap-2">
                <Input
                  ref={queryRef}
                  type="text"
                  placeholder="用一句话描述要找的资料，例如「差旅报销标准」"
                  autoComplete="off"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void search();
                    }
                  }}
                />
                <Button
                  type="button"
                  disabled={searching}
                  onClick={() => void search()}
                >
                  {searching ? "检索中…" : "检索"}
                </Button>
              </div>
              <StaggerList className="mt-3 flex flex-col gap-2">
                {searching ? (
                  <div className="px-1 py-6 text-center text-[12.5px] text-ed-text-faint">
                    正在检索知识库…
                  </div>
                ) : hits.length === 0 ? (
                  <div className="px-1 py-6 text-center text-[12.5px] text-ed-text-faint">
                    {query.trim()
                      ? "没有召回到相关来源，换个说法试试。"
                      : "用一句话描述你要找的资料，从知识库里召回候选来源。"}
                  </div>
                ) : (
                  hits.map((hit) => {
                    const already = enabled.has(hit.docId);
                    const checked = already || picked.has(hit.docId);
                    // 勾选/去重都认 docId，展示才用后端关联出来的文件名
                    const label = sourceLabel(hit);
                    return (
                      <motion.label
                        key={hit.docId}
                        variants={staggerItemVariants}
                        className={`hit-row flex cursor-pointer items-start gap-2.5 rounded-lg border border-ed-border px-[11px] py-2.5 transition-all duration-200 ease-out hover:-translate-y-px hover:border-ed-border-strong hover:shadow-[0_6px_18px_rgba(24,30,60,0.08)] ${already ? "bg-ed-panel-soft" : "bg-ed-panel"}`}
                      >
                        <Checkbox
                          className="mt-0.5"
                          checked={checked}
                          disabled={already}
                          aria-label={`添加「${label}」到当前来源`}
                          onCheckedChange={(v) => {
                            setPicked((prev) => {
                              const next = new Set(prev);
                              if (v) next.add(hit.docId);
                              else next.delete(hit.docId);
                              return next;
                            });
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="overflow-hidden text-ellipsis whitespace-nowrap text-[12.5px] font-semibold text-ed-text"
                              title={label}
                            >
                              {label}
                            </span>
                            {hit.matchedFilename && (
                              <span
                                className="flex-none rounded-full bg-ed-primary-soft px-[7px] py-px text-[10.5px] font-semibold text-ed-primary"
                                title={`文件名匹配到「${hit.matchedFilename}」`}
                              >
                                文件名匹配
                              </span>
                            )}
                            {already && (
                              <span className="flex-none rounded-full bg-ed-border px-[7px] py-px text-[10.5px] font-semibold text-ed-text-faint">
                                已在来源中
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] text-ed-text-faint">
                            {/* hits 为 0 表示正文没召回到，仅靠文件名进的候选，此时相关度没有意义 */}
                            {hit.hits === 0
                              ? "按文件名匹配 · 下方为文档开头"
                              : `命中 ${hit.hits} 块 · 相关度 ${hit.score.toFixed(2)}`}
                            {hit.heading ? ` · ${hit.heading}` : ""}
                          </div>
                          <div className="mt-[5px] whitespace-pre-wrap break-words text-xs leading-[1.6] text-ed-text-secondary">
                            {hit.snippet.slice(0, 220)}
                            {hit.snippet.length > 220 ? "…" : ""}
                          </div>
                        </div>
                      </motion.label>
                    );
                  })
                )}
              </StaggerList>
            </div>
          </TabsContent>

          <TabsContent
            value="web"
            className="ed-scroll min-h-0 flex-1 overflow-y-auto"
          >
            <div>
              <div className="flex gap-2">
                <Input
                  type="text"
                  placeholder="用关键词或一句话描述要找的资料，从互联网上搜索"
                  autoComplete="off"
                  value={webQuery}
                  onChange={(e) => setWebQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void searchWebAction();
                    }
                  }}
                />
                <select
                  className="h-9 rounded-md border border-ed-border bg-ed-panel px-2 text-[12.5px] text-ed-text hover:border-ed-border-strong focus:border-ed-accent focus:outline-none"
                  value={webFiletype}
                  onChange={(e) =>
                    setWebFiletype(e.target.value as typeof webFiletype)
                  }
                >
                  <option value="">全部类型</option>
                  <option value="pdf">PDF</option>
                  <option value="doc">Word (.doc)</option>
                  <option value="docx">Word (.docx)</option>
                  <option value="ppt">PPT (.ppt)</option>
                  <option value="pptx">PPT (.pptx)</option>
                  <option value="xls">Excel (.xls)</option>
                  <option value="xlsx">Excel (.xlsx)</option>
                  <option value="txt">纯文本</option>
                  <option value="md">Markdown</option>
                </select>
                <Button
                  type="button"
                  disabled={webSearching || webLoadingMore}
                  onClick={() => void searchWebAction()}
                >
                  {webSearching ? "检索中…" : "搜索"}
                </Button>
              </div>
              <p className="mt-1.5 text-[11px] text-ed-text-faint">
                勾选后点「添加」才会抓取网页正文并入库。支持 filetype
                过滤（如仅搜索 PDF 文档）。正文按 HTML
                结构提取，纯前端渲染、需登录或反爬的页面可能抓不到内容，抓取结果会显示在每条下方。
              </p>
              {webNotice && (
                <p className="mt-1.5 text-[11px] text-ed-text-faint">
                  {webNotice}
                </p>
              )}
              <StaggerList className="mt-3 flex flex-col gap-2">
                {webSearching ? (
                  <div className="px-1 py-6 text-center text-[12.5px] text-ed-text-faint">
                    正在全网搜索…
                  </div>
                ) : webHits.length === 0 ? (
                  <div className="px-1 py-6 text-center text-[12.5px] text-ed-text-faint">
                    {webQuery.trim()
                      ? "没有搜索到相关结果，换个关键词试试。"
                      : "输入关键词，从互联网上搜索可入库的资料。"}
                  </div>
                ) : (
                  webHits.map((hit) => {
                    const checked = pickedWebUrls.has(hit.url);
                    const status = webStatus[hit.url];
                    return (
                      <motion.label
                        key={hit.url}
                        variants={staggerItemVariants}
                        className={`hit-row flex cursor-pointer items-start gap-2.5 rounded-lg border border-ed-border px-[11px] py-2.5 transition-all duration-200 ease-out hover:-translate-y-px hover:border-ed-border-strong hover:shadow-[0_6px_18px_rgba(24,30,60,0.08)] ${status?.state === "done" ? "bg-ed-panel-soft" : "bg-ed-panel"}`}
                      >
                        <Checkbox
                          className="mt-0.5"
                          checked={checked}
                          disabled={submitting || status?.state === "done"}
                          aria-label={`抓取「${hit.title}」并加入当前来源`}
                          onCheckedChange={(v) => {
                            setPickedWebUrls((prev) => {
                              const next = new Set(prev);
                              if (v) next.add(hit.url);
                              else next.delete(hit.url);
                              return next;
                            });
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="overflow-hidden text-ellipsis whitespace-nowrap text-[12.5px] font-semibold text-ed-text"
                              title={hit.title}
                            >
                              {hit.title}
                            </span>
                            <span className="flex-none rounded-full bg-ed-border px-[7px] py-px text-[10.5px] font-semibold text-ed-text-faint">
                              全网
                            </span>
                          </div>
                          <div
                            className="mt-0.5 truncate text-[11px] text-ed-text-faint"
                            title={hit.url}
                          >
                            {hit.url}
                          </div>
                          {hit.snippet && (
                            <div className="mt-[5px] whitespace-pre-wrap break-words text-xs leading-[1.6] text-ed-text-secondary">
                              {hit.snippet.slice(0, 220)}
                              {hit.snippet.length > 220 ? "…" : ""}
                            </div>
                          )}
                          {status && (
                            <div
                              className={`mt-1 break-words text-[11px] ${status.state === "error" ? "text-ed-danger" : "text-ed-text-faint"}`}
                            >
                              {status.message}
                            </div>
                          )}
                        </div>
                      </motion.label>
                    );
                  })
                )}
              </StaggerList>
              {webHits.length > 0 && (
                <div className="mt-3 flex justify-center">
                  {webHasMore ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={webLoadingMore || webSearching}
                      onClick={() => void searchWebAction(true)}
                    >
                      {webLoadingMore ? "加载中…" : "加载更多"}
                    </Button>
                  ) : (
                    <span className="text-[11px] text-ed-text-faint">
                      已经到底了，换个关键词可以搜到更多资料。
                    </span>
                  )}
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent
            value="upload"
            className="ed-scroll min-h-0 flex-1 overflow-y-auto"
          >
            <div>
              <div
                className={`rounded-xl border-2 border-dashed px-4 py-6 text-center transition-all duration-200 ease-out ${dragOver ? "scale-[1.01] border-ed-primary bg-ed-primary-soft shadow-[0_8px_24px_rgba(91,84,214,0.12)]" : "border-ed-border-strong hover:border-ed-primary/50 hover:bg-ed-primary-tint/30"}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  addFiles([...(e.dataTransfer.files ?? [])]);
                }}
              >
                <p className="mb-2.5 text-[12.5px] text-ed-text-secondary">
                  拖拽文件到这里，或
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                >
                  选择文件
                </Button>
                <p className="mb-0 mt-2 text-[11px] text-ed-text-faint">
                  支持 pdf / png / jpg / jpeg / bmp / gif / webp / docx / md / markdown / txt，单个文件不超过 50MB
                </p>
              </div>
              <StaggerList className="mt-3 flex flex-col gap-1.5">
                {files.map((item) => {
                  const status =
                    item.state === "uploading"
                      ? "正在解析入库…"
                      : item.state === "done"
                        ? item.message || "已入库"
                        : item.state === "error"
                          ? item.message || "入库失败"
                          : formatSize(item.file.size);
                  const statusTone =
                    item.state === "uploading"
                      ? "text-ed-primary"
                      : item.state === "done"
                        ? "text-ed-success"
                        : item.state === "error"
                          ? "text-ed-danger"
                          : "text-ed-text-faint";
                  return (
                    <StaggerItem
                      key={item.key}
                      className={`file-row flex items-center gap-2.5 rounded-lg border bg-ed-panel px-2.5 py-[9px] transition-all duration-200 ease-out hover:-translate-y-px hover:shadow-[0_6px_18px_rgba(24,30,60,0.08)] ${item.state === "error" ? "border-ed-danger" : "border-ed-border hover:border-ed-border-strong"}`}
                    >
                      <Checkbox
                        checked={item.checked}
                        disabled={item.state !== "idle"}
                        aria-label={`上传「${item.file.name}」`}
                        onCheckedChange={(v) =>
                          setFiles((prev) =>
                            prev.map((f) =>
                              f.key === item.key
                                ? { ...f, checked: v === true }
                                : f,
                            ),
                          )
                        }
                      />
                      <div className="min-w-0 flex-1">
                        <div
                          className="overflow-hidden text-ellipsis whitespace-nowrap text-[12.5px] font-semibold text-ed-text"
                          title={item.file.name}
                        >
                          {item.file.name}
                        </div>
                        <div className={`mt-0.5 text-[11px] ${statusTone}`}>
                          {status}
                        </div>
                      </div>
                      {item.state === "idle" && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="flex-none text-ed-text-faint hover:bg-ed-danger-bg hover:text-ed-danger"
                          aria-label="移除"
                          title="移除"
                          onClick={() =>
                            setFiles((prev) =>
                              prev.filter((f) => f.key !== item.key),
                            )
                          }
                        >
                          <TrashIcon />
                        </Button>
                      )}
                    </StaggerItem>
                  );
                })}
              </StaggerList>
              <input
                ref={fileInputRef}
                type="file"
                hidden
                multiple
                accept=".pdf,.png,.jpg,.jpeg,.bmp,.gif,.webp,.docx,.md,.markdown,.txt"
                onChange={(e) => {
                  addFiles([...(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
            </div>
          </TabsContent>
        </Tabs>

        <DialogFooter className="items-center sm:justify-between">
          <span className="flex-1 text-[11.5px] text-ed-text-faint">
            {footerParts.join(" · ")}
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={close}>
              取消
            </Button>
            <Button
              type="button"
              disabled={submitDisabled}
              onClick={() => void submit()}
            >
              {submitting ? "正在添加…" : "添加到当前来源"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
