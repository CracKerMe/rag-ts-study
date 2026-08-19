import type { Editor } from '@tiptap/core';
import { forwardRef, useImperativeHandle, useRef, useState } from 'react';

export interface SelectionBubbleHandle {
  hidden: boolean;
  contains: (node: Node) => boolean;
  hide: () => void;
  refresh: (suppress: boolean) => void;
}

/** 选区快捷动作 -> 落给 Agent 的自然语言指令 */
const QUICK_PROMPTS: Record<string, string> = {
  polish: '润色我选中的这段文字，保持原意不变，优化措辞与流畅度。',
  expand: '扩写我选中的这段文字，先检索知识库补充可靠细节，再提出修改建议。',
  shorten: '精简我选中的这段文字，去掉冗余，保留核心信息。',
  translate: '把我选中的这段文字翻译成地道的英文。',
  fix: '修正我选中的这段文字中的错别字、语法、标点问题，不改变原意。',
};
const QUICK_LABELS: Record<string, string> = { polish: '润色', expand: '扩写', shorten: '精简', translate: '翻译', fix: '纠错' };

/** 选区浮动条：以 Ask AI 为主入口、快捷动作为辅。 */
export const SelectionBubble = forwardRef<
  SelectionBubbleHandle,
  { editor: Editor; revision: number; bounds: () => DOMRect; onAsk: () => void; onQuickAction: (prompt: string) => void }
>(function SelectionBubble({ editor, bounds, onAsk, onQuickAction }, ref) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  function hide(): void {
    setPos(null);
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

  return (
    <div
      ref={rootRef}
      className="bubble fixed z-[100] flex -translate-x-1/2 items-center gap-[3px] rounded-[11px] bg-[#1e2230] p-1.5 shadow-ed-lg"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <button
        type="button"
        className="ask inline-flex items-center gap-1.5 rounded-lg bg-[image:var(--ed-grad)] px-2.5 py-1.5 text-[12.5px] font-semibold text-white transition-[filter] hover:brightness-110"
        onClick={() => {
          hide();
          onAsk();
        }}
      >
        ✦ Ask AI <span className="rounded bg-white/20 px-1 text-[10.5px] opacity-80">⌘K</span>
      </button>
      <span className="mx-[3px] h-[17px] w-px bg-white/18" />
      {Object.keys(QUICK_PROMPTS).map((key) => (
        <button
          key={key}
          type="button"
          className="whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold text-[#dfe2ec] transition-colors hover:bg-white/14"
          onClick={() => {
            hide();
            onQuickAction(QUICK_PROMPTS[key]);
          }}
        >
          {QUICK_LABELS[key]}
        </button>
      ))}
    </div>
  );
});
