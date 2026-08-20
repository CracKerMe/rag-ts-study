import { useEffect, useRef, useState } from "react";
import type { SourceHit } from "../../agent/protocol.js";
import { toast } from "./ToastHost.js";
import { useDocumentEvent } from "../hooks/useDocumentEvent.js";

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

function Checkbox({
  checked,
  disabled,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
  ariaLabel: string;
}) {
  return (
    <span className="cb relative mt-0.5 block h-[18px] w-[18px] flex-none">
      <input
        type="checkbox"
        className="absolute inset-0 z-[1] m-0 h-full w-full cursor-pointer opacity-0"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        className={`pointer-events-none absolute inset-0 grid place-items-center rounded-md border-[1.5px] transition-colors ${checked ? "border-ed-primary bg-ed-primary" : "border-ed-border-strong bg-ed-panel"}`}
      >
        <svg
          className={`h-[11px] w-[11px] stroke-white transition-[opacity,transform] ${checked ? "scale-100 opacity-100" : "scale-[0.4] opacity-0"}`}
          viewBox="0 0 24 24"
          fill="none"
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m5 12 4.5 4.5L19 7" />
        </svg>
      </span>
    </span>
  );
}

/**
 * 「+ 添加来源」弹窗：检索召回 + 本地上传两条入口，勾选后一并加入当前来源。
 */
export function AddSourceModal({
  open,
  enabledSourceNames,
  onClose,
  onAdd,
}: {
  open: boolean;
  enabledSourceNames: () => string[];
  onClose: () => void;
  onAdd: (sources: string[]) => void | Promise<void>;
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
  const returnFocus = useRef<HTMLElement | null>(null);
  const filesRef = useRef(files);
  filesRef.current = files;

  useEffect(() => {
    if (!open) return;
    setEnabled(new Set(enabledSourceNames()));
    setHits([]);
    setPicked(new Set());
    setFiles([]);
    setSearching(false);
    setSubmitting(false);
    setQuery("");
    setPane("search");
    returnFocus.current = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => queryRef.current?.focus(), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  useDocumentEvent("keydown", onKey, { capture: true });

  function close(): void {
    if (submitting) {
      toast("正在入库，请稍候…", "err");
      return;
    }
    onClose();
    returnFocus.current?.focus?.();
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
      const res = await fetch("/sources/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        results?: SourceHit[];
      };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setHits(data.results ?? []);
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
        const form = new FormData();
        form.append("file", item.file);
        const res = await fetch("/ingest", { method: "POST", body: form });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          source?: string;
          chunks?: number;
        };
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        setFiles((prev) =>
          prev.map((f) =>
            f.key === item.key
              ? {
                  ...f,
                  state: "done",
                  message: `已入库 · ${data.chunks ?? 0} 块`,
                }
              : f,
          ),
        );
        added.push(data.source || item.file.name);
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

  if (!open) return null;

  const submitDisabled =
    submitting || (picked.size === 0 && pendingUploads.length === 0);
  const footerParts: string[] = [];
  if (picked.size > 0) footerParts.push(`已选 ${picked.size} 个召回来源`);
  if (pendingUploads.length > 0)
    footerParts.push(`${pendingUploads.length} 个待上传文件`);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-source-title"
      className="fixed inset-0 z-[500] flex items-center justify-center bg-[rgba(20,24,40,0.38)] p-5 backdrop-blur-[3px] animate-[fade_0.16s_ease_both]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="flex max-h-[82vh] w-[min(640px,92vw)] flex-col overflow-hidden rounded-2xl border border-ed-border bg-ed-panel shadow-ed-lg animate-[pop_0.2s_cubic-bezier(0.2,0.8,0.3,1)_both]">
        <div className="flex flex-none items-center gap-3 px-[18px] pt-4">
          <h2
            id="add-source-title"
            className="flex-1 text-[15px] font-bold text-ed-text"
          >
            添加来源
          </h2>
          <button
            type="button"
            className="btn ghost grid h-[26px] w-[26px] flex-none place-items-center rounded-lg text-ed-text-faint transition-colors hover:bg-ed-panel-soft hover:text-ed-text"
            aria-label="关闭"
            onClick={close}
          >
            ✕
          </button>
        </div>

        <div
          role="tablist"
          className="mx-[18px] mt-3 flex flex-none gap-1 rounded-[10px] bg-ed-panel-soft p-[3px]"
        >
          <button
            type="button"
            role="tab"
            className={`flex-1 rounded-lg py-[7px] text-[12.5px] font-semibold transition-colors ${pane === "search" ? "bg-ed-panel text-ed-primary shadow-[0_1px_3px_rgba(0,0,0,0.08)]" : "text-ed-text-secondary"}`}
            onClick={() => setPane("search")}
          >
            检索召回
          </button>
          <button
            type="button"
            role="tab"
            className={`flex-1 rounded-lg py-[7px] text-[12.5px] font-semibold transition-colors ${pane === "upload" ? "bg-ed-panel text-ed-primary shadow-[0_1px_3px_rgba(0,0,0,0.08)]" : "text-ed-text-secondary"}`}
            onClick={() => setPane("upload")}
          >
            本地上传
          </button>
        </div>

        <div className="ed-scroll min-h-[260px] flex-1 overflow-y-auto px-[18px] pt-3.5">
          {pane === "search" ? (
            <div>
              <div className="flex gap-2">
                <input
                  ref={queryRef}
                  type="text"
                  className="flex-1 rounded-[9px] border border-ed-border-strong px-3 py-2.5 text-[13px] text-ed-text outline-none transition-[border-color,box-shadow] focus:border-ed-primary focus:shadow-[0_0_0_3px_rgba(91,91,214,0.12)]"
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
                <button
                  type="button"
                  className="btn primary rounded-[9px] bg-ed-primary px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-ed-primary-hover disabled:opacity-50"
                  disabled={searching}
                  onClick={() => void search()}
                >
                  检索
                </button>
              </div>
              <div className="mt-3 flex flex-col gap-2">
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
                    const already = enabled.has(hit.source);
                    const checked = already || picked.has(hit.source);
                    return (
                      <label
                        key={hit.source}
                        className={`hit-row flex cursor-pointer items-start gap-2.5 rounded-[10px] border border-ed-border px-[11px] py-2.5 transition-colors hover:border-ed-border-strong ${already ? "bg-ed-panel-soft" : "bg-ed-panel"}`}
                      >
                        <Checkbox
                          checked={checked}
                          disabled={already}
                          ariaLabel={`添加「${hit.source}」到当前来源`}
                          onChange={(v) => {
                            setPicked((prev) => {
                              const next = new Set(prev);
                              if (v) next.add(hit.source);
                              else next.delete(hit.source);
                              return next;
                            });
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="overflow-hidden text-ellipsis whitespace-nowrap text-[12.5px] font-semibold text-ed-text"
                              title={hit.source}
                            >
                              {hit.source}
                            </span>
                            {already && (
                              <span className="flex-none rounded-full bg-ed-border px-[7px] py-px text-[10.5px] font-semibold text-ed-text-faint">
                                已在来源中
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] text-ed-text-faint">
                            命中 {hit.hits} 块 · 相关度 {hit.score.toFixed(2)}
                            {hit.heading ? ` · ${hit.heading}` : ""}
                          </div>
                          <div className="mt-[5px] whitespace-pre-wrap break-words text-xs leading-[1.6] text-ed-text-secondary">
                            {hit.snippet.slice(0, 220)}
                            {hit.snippet.length > 220 ? "…" : ""}
                          </div>
                        </div>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div>
              <div
                className={`rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors ${dragOver ? "border-ed-primary bg-ed-primary-soft" : "border-ed-border-strong"}`}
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
                <button
                  type="button"
                  className="btn rounded-lg border border-ed-border bg-ed-panel px-4 py-2 text-xs font-semibold text-ed-text transition-colors hover:bg-ed-panel-sunk"
                  onClick={() => fileInputRef.current?.click()}
                >
                  选择文件
                </button>
                <p className="mb-0 mt-2 text-[11px] text-ed-text-faint">
                  支持 pdf / docx / md / markdown / txt，单个文件不超过 50MB
                </p>
              </div>
              <div className="mt-3 flex flex-col gap-1.5">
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
                    <div
                      key={item.key}
                      className={`file-row flex items-center gap-2.5 rounded-[10px] border bg-ed-panel px-2.5 py-[9px] ${item.state === "error" ? "border-ed-danger" : "border-ed-border"}`}
                    >
                      <Checkbox
                        checked={item.checked}
                        disabled={item.state !== "idle"}
                        ariaLabel={`上传「${item.file.name}」`}
                        onChange={(v) =>
                          setFiles((prev) =>
                            prev.map((f) =>
                              f.key === item.key ? { ...f, checked: v } : f,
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
                        <button
                          type="button"
                          className="grid h-[26px] w-[26px] flex-none place-items-center rounded-lg text-ed-text-faint transition-colors hover:bg-ed-danger-bg hover:text-ed-danger"
                          aria-label="移除"
                          title="移除"
                          onClick={() =>
                            setFiles((prev) =>
                              prev.filter((f) => f.key !== item.key),
                            )
                          }
                        >
                          <svg
                            viewBox="0 0 24 24"
                            className="h-3.5 w-3.5 stroke-current"
                            fill="none"
                            strokeWidth={1.8}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="M3 6h18" />
                            <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                            <path d="M10 11v6" />
                            <path d="M14 11v6" />
                          </svg>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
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
          )}
        </div>

        <div className="mt-3.5 flex flex-none items-center gap-2.5 border-t border-ed-border px-[18px] py-3.5">
          <span className="flex-1 text-[11.5px] text-ed-text-faint">
            {footerParts.join(" · ")}
          </span>
          <button
            type="button"
            className="btn rounded-lg border border-ed-border bg-ed-panel px-4 py-[7px] text-xs font-semibold text-ed-text transition-colors hover:bg-ed-panel-sunk"
            onClick={close}
          >
            取消
          </button>
          <button
            type="button"
            className="btn primary rounded-lg bg-ed-primary px-4 py-[7px] text-xs font-semibold text-white transition-colors hover:bg-ed-primary-hover disabled:opacity-50"
            disabled={submitDisabled}
            onClick={() => void submit()}
          >
            {submitting ? "正在添加…" : "添加到当前来源"}
          </button>
        </div>
      </div>
    </div>
  );
}
