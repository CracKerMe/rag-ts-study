import type { Editor } from '@tiptap/core';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { listSuggestions, suggestionAt, type Suggestion } from '@/features/editor/extensions/ai-suggestion';
import { MOD, esc } from '@/lib/dom';
import { confirmDialog, promptDialog } from '@/components/overlays/ConfirmHost';
import { InlineTextEditor } from '@/features/editor/components/InlineTextEditor';
import { toast } from '@/components/overlays/ToastHost';

const KIND_LABEL: Record<Suggestion['kind'], string> = { replace: '修改', insert: '新增', delete: '删除' };

export interface ReviewLayerHandle {
  count: number;
  popoverOpen: boolean;
  contains: (node: Node) => boolean;
  hide: () => void;
  stepBy: (delta: number) => void;
  focusSuggestion: (id: string) => void;
  acceptFocusedOrJump: () => void;
  rejectFocusedOrJump: () => void;
  rejectAll: (silent?: boolean) => Promise<void>;
  /** 批量采纳/拒绝指定子集（来自 Agent 卡片的「采纳所选/拒绝所选」），单事务、单条撤销 */
  acceptMany: (ids: string[]) => void;
  rejectMany: (ids: string[]) => void;
}

function remaining(prefix: string, left: number): string {
  return left > 0 ? `${prefix} · 还剩 ${left} 处` : `${prefix} · 已全部审阅完`;
}

/**
 * 审阅层：编辑器内的 Accept/Reject 浮窗 + 底部「N 处待审阅」导航条。
 * 每次 `revision` 变化（即每次 ProseMirror transaction）都从编辑器状态重新派生建议列表，
 * 不再需要手工调用 `.refresh()`。
 */
export const ReviewLayer = forwardRef<
  ReviewLayerHandle,
  {
    editor: Editor;
    revision: number;
    bounds: () => DOMRect;
    onItemsChange: (items: Suggestion[]) => void;
    onDecision: (suggestionId: string, state: 'accepted' | 'rejected', reason?: string) => void;
  }
>(function ReviewLayer({ editor, revision, bounds, onItemsChange, onDecision }, ref) {
  const [cursor, setCursor] = useState(0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  const items = listSuggestions(editor);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    onItemsChange(items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  // 每次事务后重新定位浮窗 / 判断光标是否落在某处改动上
  useEffect(() => {
    const list = itemsRef.current;
    if (list.length === 0) {
      setActiveId(null);
      setPos(null);
      return;
    }
    let c = cursor;
    if (c >= list.length) c = list.length - 1;

    if (!editor.isFocused) {
      setActiveId(null);
      setPos(null);
      if (c !== cursor) setCursor(c);
      return;
    }
    const { from, to } = editor.state.selection;
    const target = suggestionAt(list, from, to);
    if (!target) {
      setActiveId(null);
      setPos(null);
      if (c !== cursor) setCursor(c);
      return;
    }
    const idx = list.indexOf(target);
    if (idx !== cursor) setCursor(idx);
    showAt(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  function showAt(target: Suggestion): void {
    setActiveId(target.id);
    setEditing(false);
    try {
      const anchor = target.kind === 'delete' ? target.oldFrom : target.newFrom;
      const clamped = Math.max(0, Math.min(anchor, editor.state.doc.content.size - 1));
      const rect = editor.view.coordsAtPos(clamped);
      const width = popoverRef.current?.offsetWidth || 300;
      const b = bounds();
      const minLeft = b.left + 8;
      const maxLeft = b.right - width - 8;
      let left = rect.left - width / 2;
      left = maxLeft >= minLeft ? Math.max(minLeft, Math.min(maxLeft, left)) : minLeft;
      let top = rect.bottom + 10;
      if (top + 70 > window.innerHeight) top = Math.max(8, rect.top - 62);
      setPos({ left, top });
    } catch {
      setActiveId(null);
      setPos(null);
    }
  }

  function hide(): void {
    setActiveId(null);
    setPos(null);
    setEditing(false);
  }

  function focusIndex(index: number): void {
    const list = itemsRef.current;
    if (list.length === 0) return;
    const c = ((index % list.length) + list.length) % list.length;
    setCursor(c);
    const target = list[c];
    if (!target) return;
    const p = target.kind === 'delete' ? target.oldFrom : target.newFrom;
    editor.chain().focus().setTextSelection(Math.max(0, p)).scrollIntoView().run();
    showAt(target);
  }

  function stepBy(delta: number): void {
    focusIndex(cursor + delta);
  }

  function accept(): void {
    if (!activeId) return;
    const id = activeId;
    editor.commands.acceptSuggestion(id);
    onDecision(id, 'accepted');
    hide();
    toast(remaining('已采纳', itemsRef.current.length - 1), 'ok');
  }

  async function reject(): Promise<void> {
    if (!activeId) return;
    const id = activeId;
    // 拒绝理由是可选的纠偏信号：填了会被记成长期偏好，喂给 Agent 下一轮对话，
    // 避免用户每次都要重新解释同一个问题；留空不影响正常拒绝流程。
    const reason = await promptDialog({
      title: '拒绝这处修改',
      body: '可以留下一句原因，帮 Agent 下次改进（留空则直接拒绝）。',
      placeholder: '例如：这个术语不对 / 太啰嗦了',
      okLabel: '确认拒绝',
      allowEmpty: true,
    });
    if (reason === null) return; // 用户取消了整个操作
    editor.commands.rejectSuggestion(id);
    onDecision(id, 'rejected', reason.trim() || undefined);
    hide();
    toast(remaining('已拒绝，原文保留', itemsRef.current.length - 1), 'ok');
  }

  function cycleVariant(): void {
    if (!activeId) return;
    editor.commands.cycleSuggestionVariant(activeId);
  }

  function saveEdit(text: string): void {
    if (!activeId) return;
    const id = activeId;
    editor.commands.updateSuggestionText(id, text);
    setEditing(false);
    // 编辑不改变审阅状态，把光标放回这条建议上，让浮窗停留在（更新后的）原位置
    const item = listSuggestions(editor).find((s) => s.id === id);
    if (item) {
      const p = Math.max(0, Math.min(item.newFrom, editor.state.doc.content.size));
      editor.chain().focus().setTextSelection(p).run();
    }
  }

  async function acceptAll(): Promise<void> {
    const ids = itemsRef.current.map((s) => s.id);
    const n = ids.length;
    if (n === 0) return;
    const ok = await confirmDialog({
      title: `采纳全部 ${n} 处改动？`,
      body: `这 <b>${n}</b> 处 AI 建议将直接写入文档，原文被替换。此后只能用 ${MOD}Z 逐步撤销。`,
      okLabel: `采纳 ${n} 处`,
    });
    if (!ok) return;
    editor.commands.acceptAllSuggestions();
    ids.forEach((id) => onDecision(id, 'accepted'));
    hide();
    toast(`已采纳 ${n} 处改动`, 'ok');
  }

  async function rejectAll(silent = false): Promise<void> {
    const ids = itemsRef.current.map((s) => s.id);
    const n = ids.length;
    if (n === 0) return;
    if (!silent) {
      const ok = await confirmDialog({
        title: `拒绝全部 ${n} 处改动？`,
        body: `这 <b>${n}</b> 处 AI 建议会被丢弃，文档恢复成 Agent 改动前的原文。`,
        okLabel: `拒绝 ${n} 处`,
        danger: true,
      });
      if (!ok) return;
    }
    editor.commands.rejectAllSuggestions();
    ids.forEach((id) => onDecision(id, 'rejected'));
    hide();
    if (!silent) toast(`已拒绝 ${n} 处改动`, 'ok');
  }

  function acceptMany(ids: string[]): void {
    if (ids.length === 0) return;
    if (!editor.commands.acceptSuggestions(ids)) return;
    ids.forEach((id) => onDecision(id, 'accepted'));
    hide();
    toast(`已采纳 ${ids.length} 处改动`, 'ok');
  }

  function rejectMany(ids: string[]): void {
    if (ids.length === 0) return;
    if (!editor.commands.rejectSuggestions(ids)) return;
    ids.forEach((id) => onDecision(id, 'rejected'));
    hide();
    toast(`已拒绝 ${ids.length} 处改动`, 'ok');
  }

  useImperativeHandle(
    ref,
    () => ({
      get count() {
        return itemsRef.current.length;
      },
      get popoverOpen() {
        return activeId != null;
      },
      contains: (node: Node) => activeId != null && !!popoverRef.current?.contains(node),
      hide,
      stepBy,
      focusSuggestion: (id: string) => {
        const idx = itemsRef.current.findIndex((s) => s.id === id);
        if (idx >= 0) focusIndex(idx);
      },
      acceptFocusedOrJump: () => {
        if (!activeId) return focusIndex(cursor);
        accept();
        if (itemsRef.current.length > 1) focusIndex(cursor);
      },
      rejectFocusedOrJump: () => {
        if (!activeId) return focusIndex(cursor);
        void reject().then(() => {
          if (itemsRef.current.length > 1) focusIndex(cursor);
        });
      },
      rejectAll,
      acceptMany,
      rejectMany,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeId, cursor],
  );

  const active = activeId ? items.find((s) => s.id === activeId) : null;

  return (
    <>
      {items.length > 0 && (
        <div
          role="toolbar"
          aria-label="AI 改动审阅"
          className="review-bar absolute bottom-[52px] left-1/2 z-40 flex max-w-[calc(100vw-32px)] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-[rgba(30,34,48,0.94)] px-2 py-1.5 pl-3.5 text-[12.5px] font-semibold text-white shadow-ed-lg backdrop-blur-[10px]"
        >
          <span>
            <span className="mr-1 rounded-full bg-ed-accent px-2 py-px text-[11px] font-extrabold">{items.length}</span>处 AI 改动待审阅
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="flex-none rounded-full text-white hover:bg-white/20 hover:text-white"
            title="上一处（⇧⌥↑）"
            onClick={() => stepBy(-1)}
          >
            ‹
          </Button>
          <span className="min-w-[34px] text-center text-[11.5px] font-bold tabular-nums opacity-60">
            {activeId ? `${cursor + 1}/${items.length}` : `–/${items.length}`}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="flex-none rounded-full text-white hover:bg-white/20 hover:text-white"
            title="下一处（⇧⌥↓）"
            onClick={() => stepBy(1)}
          >
            ›
          </Button>
          <span className="mx-[3px] h-4 w-px bg-white/18" />
          <Button
            type="button"
            variant="default"
            size="sm"
            className="h-7 flex-none rounded-full bg-[rgba(23,147,107,0.8)] px-3 text-white hover:bg-[rgba(23,147,107,1)]"
            onClick={() => void acceptAll()}
          >
            全部采纳
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 flex-none rounded-full px-3 text-white hover:bg-[rgba(229,72,77,0.85)] hover:text-white"
            onClick={() => void rejectAll()}
          >
            全部拒绝
          </Button>
        </div>
      )}

      {active && pos && (
        <div
          ref={popoverRef}
          role="group"
          aria-label="改动审阅"
          className="decision fixed z-[110] flex max-w-[380px] items-center gap-0.5 rounded-xl border border-ed-border bg-ed-panel p-1.5 shadow-ed-lg select-none"
          style={{ left: pos.left, top: pos.top }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {editing ? (
            <InlineTextEditor initialText={active.replacement} minWidth={280} onSave={saveEdit} onCancel={() => setEditing(false)} />
          ) : (
            <>
              <span
                className={`flex-none rounded px-[7px] py-0.5 text-[10.5px] font-extrabold ${
                  active.kind === 'replace' ? 'bg-ed-primary-soft text-ed-primary' : active.kind === 'insert' ? 'bg-ed-success-bg text-ed-success' : 'bg-ed-danger-bg text-ed-danger'
                }`}
              >
                {KIND_LABEL[active.kind]}
              </span>
              {active.reason && <span className="max-w-[150px] overflow-hidden text-ellipsis whitespace-nowrap px-2 text-[11.5px] text-ed-text-secondary">{active.reason}</span>}
              <span
                className="flex-none px-1.5 text-[11.5px] text-ed-text-faint"
                dangerouslySetInnerHTML={{
                  __html:
                    active.kind === 'insert'
                      ? `新增 ${active.replacement.length} 字`
                      : active.kind === 'delete'
                        ? `删除 ${active.original.length} 字`
                        : `${esc(String(active.original.length))} → ${esc(String(active.replacement.length))} 字`,
                }}
              />
              {active.variantsHtml && active.variantsHtml.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto flex-none rounded-lg px-2.5 py-1.5 text-[12.5px] font-bold text-ed-text-secondary hover:bg-ed-panel-sunk hover:text-ed-text"
                  title={`换一种写法（${(active.variantIndex ?? 0) + 1}/${active.variantsHtml.length}）`}
                  onClick={cycleVariant}
                >
                  ⟲ 换一种
                </Button>
              )}
              {active.kind !== 'delete' && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto flex-none rounded-lg px-2.5 py-1.5 text-[12.5px] font-bold text-ed-text-secondary hover:bg-ed-panel-sunk hover:text-ed-text"
                  title="编辑候选文本后再采纳"
                  onClick={() => setEditing(true)}
                >
                  ✎ 编辑
                </Button>
              )}
              <span className="mx-[3px] h-4 w-px flex-none bg-ed-border" />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-auto rounded-lg px-2.5 py-1.5 text-[12.5px] font-bold text-ed-text hover:bg-ed-danger-bg hover:text-ed-danger"
                title="拒绝（恢复原文）"
                onClick={() => void reject()}
              >
                ✕ 拒绝
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                className="h-auto rounded-lg bg-ed-success px-2.5 py-1.5 text-[12.5px] font-bold text-white hover:bg-[#12805d]"
                title="采纳（采用新文）"
                onClick={accept}
              >
                ✓ 采纳
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-auto rounded-lg px-2.5 py-1.5 text-[12.5px] font-bold text-ed-text-faint hover:bg-ed-panel-sunk"
                title="收起"
                onClick={hide}
              >
                ×
              </Button>
            </>
          )}
        </div>
      )}
    </>
  );
});
