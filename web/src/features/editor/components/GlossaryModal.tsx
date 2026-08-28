import { useEffect, useState } from "react";
import { TrashIcon } from "@phosphor-icons/react";
import {
  addGlossaryTerm,
  deleteGlossaryTerm,
  fetchGlossary,
  saveStyleGuide,
  type GlossaryTerm,
} from "@/features/editor/api/glossary";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { confirmDialog } from "@/components/overlays/ConfirmHost";
import { toast } from "@/components/overlays/ToastHost";

/**
 * 项目术语表与写作风格：注入续写与 Agent 的系统提示，保证专有名词写法与语气跨会话一致。
 * 风格文本失焦即自动保存；术语表增删即时生效，不需要额外的「保存」按钮。
 */
export function GlossaryModal({ open, projectId, onClose }: { open: boolean; projectId: string; onClose: () => void }) {
  const [styleGuide, setStyleGuideState] = useState("");
  const [savedStyleGuide, setSavedStyleGuide] = useState("");
  const [terms, setTerms] = useState<GlossaryTerm[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingStyle, setSavingStyle] = useState(false);
  const [term, setTerm] = useState("");
  const [definition, setDefinition] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    void fetchGlossary(projectId)
      .then((data) => {
        setStyleGuideState(data.styleGuide);
        setSavedStyleGuide(data.styleGuide);
        setTerms(data.terms);
      })
      .catch((err) => toast(`加载术语表失败：${err instanceof Error ? err.message : String(err)}`, "err"))
      .finally(() => setLoading(false));
  }, [open, projectId]);

  async function commitStyleGuide(): Promise<void> {
    if (styleGuide === savedStyleGuide) return;
    setSavingStyle(true);
    try {
      await saveStyleGuide(projectId, styleGuide);
      setSavedStyleGuide(styleGuide);
    } catch (err) {
      toast(`保存写作风格失败：${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      setSavingStyle(false);
    }
  }

  async function handleAdd(): Promise<void> {
    const t = term.trim();
    if (!t) return;
    setAdding(true);
    try {
      const row = await addGlossaryTerm(projectId, t, definition.trim());
      setTerms((prev) => [...prev, row].sort((a, b) => a.term.localeCompare(b.term, "zh-CN")));
      setTerm("");
      setDefinition("");
    } catch (err) {
      toast(`添加术语失败：${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      setAdding(false);
    }
  }

  async function handleDelete(row: GlossaryTerm): Promise<void> {
    const ok = await confirmDialog({ title: `删除术语「${row.term}」？`, body: "删除后续写与 Agent 不再参考这条术语。", okLabel: "删除", danger: true });
    if (!ok) return;
    try {
      await deleteGlossaryTerm(projectId, row.id);
      setTerms((prev) => prev.filter((t) => t.id !== row.id));
    } catch (err) {
      toast(`删除失败：${err instanceof Error ? err.message : String(err)}`, "err");
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[82vh] w-[min(560px,92vw)] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>术语表与写作风格</DialogTitle>
        </DialogHeader>

        <div className="ed-scroll min-h-[280px] flex-1 overflow-y-auto">
          {loading ? (
            <div className="px-1 py-8 text-center text-[12.5px] text-ed-text-faint">加载中…</div>
          ) : (
            <div className="flex flex-col gap-4">
              <div>
                <div className="mb-1.5 text-[12.5px] font-semibold text-ed-text">
                  写作风格要求
                  {savingStyle && <span className="ml-2 font-normal text-ed-text-faint">保存中…</span>}
                </div>
                <Textarea
                  placeholder="例如：语气正式、避免第一人称、日期一律用 YYYY-MM-DD 格式…"
                  rows={4}
                  value={styleGuide}
                  onChange={(e) => setStyleGuideState(e.target.value)}
                  onBlur={() => void commitStyleGuide()}
                />
                <p className="mt-1 text-[11px] text-ed-text-faint">会注入续写与 Agent 的系统提示，续写/改写会尽量遵守。</p>
              </div>

              <div>
                <div className="mb-1.5 text-[12.5px] font-semibold text-ed-text">项目术语表</div>
                <div className="flex gap-2">
                  <Input placeholder="术语" value={term} onChange={(e) => setTerm(e.target.value)} className="w-[35%]" />
                  <Input
                    placeholder="含义 / 标准写法（可选）"
                    value={definition}
                    onChange={(e) => setDefinition(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleAdd();
                    }}
                  />
                  <Button type="button" disabled={adding || !term.trim()} onClick={() => void handleAdd()}>
                    添加
                  </Button>
                </div>

                <div className="mt-3 flex flex-col gap-1.5">
                  {terms.length === 0 ? (
                    <div className="px-1 py-4 text-center text-[12.5px] text-ed-text-faint">还没有术语，添加后续写/改写会保持写法一致。</div>
                  ) : (
                    terms.map((t) => (
                      <div key={t.id} className="flex items-start gap-2.5 rounded-lg border border-ed-border bg-ed-panel px-2.5 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="text-[12.5px] font-semibold text-ed-text">{t.term}</div>
                          {t.definition && <div className="mt-0.5 text-[11.5px] text-ed-text-secondary">{t.definition}</div>}
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="flex-none text-ed-text-faint hover:bg-ed-danger-bg hover:text-ed-danger"
                          aria-label="删除"
                          title="删除"
                          onClick={() => void handleDelete(t)}
                        >
                          <TrashIcon />
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              void commitStyleGuide();
              onClose();
            }}
          >
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
