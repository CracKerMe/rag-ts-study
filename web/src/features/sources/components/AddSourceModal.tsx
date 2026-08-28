import { useEffect, useRef, useState } from "react";
import { TrashIcon } from "@phosphor-icons/react";
import { motion } from "framer-motion";
import { StaggerItem, StaggerList, staggerItemVariants } from "@/components/motion/StaggerList";
import type { SourceHit } from "@/types/agent";
import { sourceLabel } from "@/lib/sourceLabel";
import { ingestSource, searchSources } from "@/features/sources/api/sources";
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

const SUPPORTED = /\.(pdf|docx|md|markdown|txt)$/i;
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

/**
 * 「+ 添加来源」弹窗：检索召回 + 本地上传两条入口，勾选后一并加入当前来源。
 */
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
  const [pane, setPane] = useState<"search" | "upload">("search");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SourceHit[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [enabled, setEnabled] = useState<Set<string>>(new Set());
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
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
        `已忽略 ${rejected} 个不支持的文件（仅支持 pdf / docx / md / markdown / txt）`,
        "err",
      );
    setFiles(next);
  }

  const pendingUploads = files.filter((f) => f.checked && f.state !== "done");

  async function submit(): Promise<void> {
    const uploads = filesRef.current.filter(
      (f) => f.checked && f.state !== "done",
    );
    const added = [...picked];
    if (added.length === 0 && uploads.length === 0) return;

    setSubmitting(true);
    let failed = 0;
    for (const item of uploads) {
      setFiles((prev) =>
        prev.map((f) =>
          f.key === item.key ? { ...f, state: "uploading", message: "" } : f,
        ),
      );
      try {
        const { docId, filename, chunks, skipped, duplicateOf } = await ingestSource(
          projectId,
          item.file,
        );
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
    setSubmitting(false);

    if (failed > 0) {
      toast(`${failed} 个文件入库失败，请查看列表`, "err");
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
    submitting || (picked.size === 0 && pendingUploads.length === 0);
  const footerParts: string[] = [];
  if (picked.size > 0) footerParts.push(`已选 ${picked.size} 个召回来源`);
  if (pendingUploads.length > 0)
    footerParts.push(`${pendingUploads.length} 个待上传文件`);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="flex max-h-[82vh] w-[min(640px,92vw)] flex-col overflow-hidden sm:max-w-[min(640px,92vw)]">
        <DialogHeader>
          <DialogTitle>添加来源</DialogTitle>
        </DialogHeader>

        <Tabs value={pane} onValueChange={(v) => setPane(v as "search" | "upload")}>
          <TabsList className="w-full">
            <TabsTrigger value="search">检索召回</TabsTrigger>
            <TabsTrigger value="upload">本地上传</TabsTrigger>
          </TabsList>

          <TabsContent value="search" className="ed-scroll min-h-[260px] flex-1 overflow-y-auto">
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

          <TabsContent value="upload" className="ed-scroll min-h-[260px] flex-1 overflow-y-auto">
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
                  支持 pdf / docx / md / markdown / txt，单个文件不超过 50MB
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
                              f.key === item.key ? { ...f, checked: v === true } : f,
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
                accept=".pdf,.docx,.md,.markdown,.txt"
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
