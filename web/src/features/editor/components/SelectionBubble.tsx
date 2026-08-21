import type { Editor } from '@tiptap/core';
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { SparkleIcon } from '@phosphor-icons/react';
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
  const anchorRef = useRef<{ selTop: number; selBottom: number; centerX: number } | null>(null);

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
    anchorRef.current = {
      selTop: Math.min(start.top, end.top),
      selBottom: Math.max(start.bottom, end.bottom),
      centerX: (start.left + end.left) / 2,
    };

    // 浮窗此前是隐藏（unmount）状态，rootRef 还没有真实尺寸，这里先按估算尺寸给个初始位置，
    // 等浮窗真正挂载出内容后，下面的 useLayoutEffect 会用测量到的真实尺寸再校正一次，避免因为
    // 「按钮数量不同导致宽度差很多」而把浮窗算到编辑器外面去。
    const rect = rootRef.current?.getBoundingClientRect();
    setPos(place(rect?.width ?? 220, rect?.height ?? 40));
  }

  /** 依据选区锚点 + 编辑器边界，把浮窗放到选区上方（放不下则退到下方，再放不下就贴边收进编辑器内） */
  function place(width: number, height: number): { left: number; top: number } {
    const a = anchorRef.current!;
    const b = bounds();
    const half = width / 2;

    let top = a.selTop - height - 10;
    if (top < b.top + 8) top = a.selBottom + 10;
    if (top + height > b.bottom - 8) top = Math.max(b.top + 8, b.bottom - height - 8);

    const minLeft = b.left + half + 8;
    const maxLeft = b.right - half - 8;
    const left = maxLeft >= minLeft ? Math.max(minLeft, Math.min(maxLeft, a.centerX)) : b.left + b.width / 2;
    return { left, top };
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

  // 浮窗内容（按钮数量）随选区上下文变化，挂载前用的是估算尺寸；挂载后用真实测量尺寸重新校正一次位置，
  // 在浏览器绘制前同步执行，不会有肉眼可见的跳动。
  useLayoutEffect(() => {
    if (!pos || !rootRef.current || !anchorRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const next = place(rect.width, rect.height);
    if (Math.abs(next.left - pos.left) > 0.5 || Math.abs(next.top - pos.top) > 0.5) setPos(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  });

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
            <SparkleIcon className="h-3.5 w-3.5" /> Ask AI <kbd className="rounded bg-white/20 px-1 py-px font-sans text-[10.5px] font-bold opacity-85">⌘K</kbd>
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
