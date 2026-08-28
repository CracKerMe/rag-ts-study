import { useEffect, useState } from "react";
import { ClockCounterClockwiseIcon, TrashIcon } from "@phosphor-icons/react";
import {
  createSnapshot,
  deleteSnapshot,
  fetchSnapshots,
  restoreSnapshot,
  type DocumentSnapshotSummary,
} from "@/features/editor/api/document";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { confirmDialog } from "@/components/overlays/ConfirmHost";
import { toast } from "@/components/overlays/ToastHost";

function formatTime(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  if (sameDay) return `今天 ${time}`;
  return `${d.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" })} ${time}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]!);
}

/**
 * 版本历史：自动快照（每 5 分钟内容有变才存一份，最多留 50 条）+ 手动命名快照（不受上限约束）。
 * 恢复前会先把「恢复前」的当下状态另存一份，误点了也能再退回来。
 */
export function VersionHistoryModal({
  open,
  projectId,
  onClose,
  onRestored,
}: {
  open: boolean;
  projectId: string;
  onClose: () => void;
  /** 恢复成功后通知外层把编辑器内容换成恢复后的正文 */
  onRestored: (doc: { html: string; source: string | null; format: string | null; chunks: number }) => void;
}) {
  const [snapshots, setSnapshots] = useState<DocumentSnapshotSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  function reload(): void {
    setLoading(true);
    void fetchSnapshots(projectId)
      .then(setSnapshots)
      .catch((err) => toast(`加载版本历史失败：${err instanceof Error ? err.message : String(err)}`, "err"))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    if (open) reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId]);

  async function handleSave(): Promise<void> {
    setSaving(true);
    try {
      await createSnapshot(projectId, label.trim() || undefined);
      setLabel("");
      reload();
    } catch (err) {
      toast(`保存版本失败：${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      setSaving(false);
    }
  }

  async function handleRestore(snapshot: DocumentSnapshotSummary): Promise<void> {
    const ok = await confirmDialog({
      title: "恢复到这个版本？",
      body: `会把当前正文替换成 <b>${formatTime(snapshot.createdAt)}</b> ${snapshot.label ? `「${escapeHtml(snapshot.label)}」` : ""} 的内容。恢复前的当下状态会自动另存一份，可以再退回来。`,
      okLabel: "恢复",
    });
    if (!ok) return;
    setBusyId(snapshot.id);
    try {
      const doc = await restoreSnapshot(projectId, snapshot.id);
      onRestored(doc);
      onClose();
      toast("已恢复到所选版本", "ok");
    } catch (err) {
      toast(`恢复失败：${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(snapshot: DocumentSnapshotSummary): Promise<void> {
    const ok = await confirmDialog({
      title: "删除这个版本？",
      body: "删除后无法恢复，仅删除这一条历史记录，不影响当前正文。",
      okLabel: "删除",
      danger: true,
    });
    if (!ok) return;
    setBusyId(snapshot.id);
    try {
      await deleteSnapshot(projectId, snapshot.id);
      setSnapshots((prev) => prev.filter((s) => s.id !== snapshot.id));
    } catch (err) {
      toast(`删除失败：${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[82vh] w-[min(520px,92vw)] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>版本历史</DialogTitle>
        </DialogHeader>

        <div className="flex gap-2">
          <Input
            placeholder="给当前版本起个名字（可选）"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleSave();
            }}
          />
          <Button type="button" disabled={saving} onClick={() => void handleSave()}>
            {saving ? "保存中…" : "保存当前版本"}
          </Button>
        </div>

        <div className="ed-scroll min-h-[200px] flex-1 overflow-y-auto">
          {loading ? (
            <div className="px-1 py-8 text-center text-[12.5px] text-ed-text-faint">加载中…</div>
          ) : snapshots.length === 0 ? (
            <div className="px-1 py-8 text-center text-[12.5px] text-ed-text-faint">
              还没有版本记录。编辑正文一段时间后会自动保存快照，也可以现在手动保存一个。
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {snapshots.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center gap-2.5 rounded-lg border border-ed-border bg-ed-panel px-2.5 py-2 hover:border-ed-border-strong"
                >
                  <ClockCounterClockwiseIcon className="h-4 w-4 flex-none text-ed-text-faint" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ed-text">
                      {formatTime(s.createdAt)}
                      {s.label && (
                        <span className="rounded-full bg-ed-primary-soft px-[7px] py-px text-[10.5px] font-semibold text-ed-primary">
                          {s.label}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-ed-text-faint">
                      {s.source ?? "未命名文档"} · {s.chunks} 块
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busyId === s.id}
                    onClick={() => void handleRestore(s)}
                  >
                    恢复
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="flex-none text-ed-text-faint hover:bg-ed-danger-bg hover:text-ed-danger"
                    aria-label="删除"
                    title="删除"
                    disabled={busyId === s.id}
                    onClick={() => void handleDelete(s)}
                  >
                    <TrashIcon />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
