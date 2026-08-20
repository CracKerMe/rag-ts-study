import type { Editor } from '@tiptap/core';
import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { InlineTextEditor } from '@/features/editor/components/InlineTextEditor';
import { actionsFor, getSelectionContext, type SelectionAction } from '@/features/editor/lib/selection-actions';
import { Button } from '@/components/ui/button';

export interface SelectionBubbleHandle {
  hidden: boolean;
  contains: (node: Node) => boolean;
  hide: () => void;
  refresh: (suppress: boolean) => void;
}

/** 选区浮动条：以 Ask AI 为主入口，快捷动作按选区上下文动态展开，另提供直接编辑选区文字的入口。 */
export const SelectionBubble = forwardRef<
  SelectionBubbleHandle,
  { editor: Editor; revision: number; bounds: () => DOMRect; onAsk: () => void; onQuickAction: (prompt: string) => void; customActions?: SelectionAction[] }
>(function SelectionBubble({ editor, bounds, onAsk, onQuickAction, customActions = [] }, ref) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<{ from: number; to: number }>({ from: 0, to: 0 });

  function hide(): void {
    setPos(null);
    setEditing(false);
  }

  function refresh(suppress: boolean): void {
    if (suppress) return hide();
    const { from, to, empty } = editor.state.selection;
    if (empty || !editor.state.doc.textBetween(from, to, '\n').trim()) return hide();

    let start: { top: number; bottom: number; left: number };
    let end: { top: number; bottom: number; left: number };
    try {
      start = editor.view.coordsAtPos(from);
      end = editor.view.coordsAtPos(to);
    } catch {
      return hide();
    }

    rangeRef.current = { from, to };
    setEditing(false);

    const rect = rootRef.current?.getBoundingClientRect();
    const width = rect?.width ?? 0;
    const height = rect?.height ?? 0;
    const b = bounds();
    const half = width / 2;
    let left = (start.left + end.left) / 2;
    let top = start.top - height - 10;
    if (top < 8) top = Math.max(start.bottom, end.bottom) + 10;

    const minLeft = b.left + half + 8;
    const maxLeft = b.right - half - 8;
    left = maxLeft >= minLeft ? Math.max(minLeft, Math.min(maxLeft, left)) : b.left + b.width / 2;
    setPos({ left, top });
  }

  function saveEdit(text: string): void {
    const { from, to } = rangeRef.current;
    editor
      .chain()
      .focus()
      .command(({ tr, dispatch }) => {
        if (dispatch) dispatch(tr.insertText(text, from, to));
        return true;
      })
      .run();
    hide();
  }

  useImperativeHandle(ref, () => ({
    get hidden() {
      return pos == null;
    },
    contains: (node: Node) => pos != null && !!rootRef.current?.contains(node),
    hide,
    refresh,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [pos]);

  if (!pos) return null;

  const ctx = getSelectionContext(editor);
  const actions = [...actionsFor('bubble', ctx), ...customActions.filter((a) => !a.needsSelection || ctx)];

  return (
    <div
      ref={rootRef}
      className="bubble fixed z-[100] flex -translate-x-1/2 items-center gap-[3px] rounded-xl bg-[#1e2230] p-1.5 shadow-ed-lg"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {editing ? (
        <InlineTextEditor
          initialText={editor.state.doc.textBetween(rangeRef.current.from, rangeRef.current.to, '\n')}
          onSave={saveEdit}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          <Button
            type="button"
            size="sm"
            className="ask gap-1.5 bg-[image:var(--ed-grad)] text-white transition-[filter] hover:bg-[image:var(--ed-grad)] hover:brightness-110"
            onClick={() => {
              hide();
              onAsk();
            }}
          >
            ✦ Ask AI <span className="rounded bg-white/20 px-1 text-[10.5px] opacity-80">⌘K</span>
          </Button>
          <span className="mx-[3px] h-4 w-px bg-white/18" />
          {ctx?.isSingleBlock && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="whitespace-nowrap text-[#dfe2ec] hover:bg-white/14 hover:text-[#dfe2ec]"
              title="直接编辑选中文字"
              onClick={() => setEditing(true)}
            >
              ✎ 编辑
            </Button>
          )}
          {actions.map((a) => (
            <Button
              key={a.id}
              type="button"
              variant="ghost"
              size="sm"
              className="whitespace-nowrap text-[#dfe2ec] hover:bg-white/14 hover:text-[#dfe2ec]"
              onClick={() => {
                hide();
                if (a.prompt) onQuickAction(a.prompt);
              }}
            >
              {a.shortLabel ?? a.label}
            </Button>
          ))}
        </>
      )}
    </div>
  );
});
