import type { Editor } from '@tiptap/core';
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { SparkleIcon } from '@phosphor-icons/react';
import { InlineAskBar, type AskTarget } from '@/features/editor/components/InlineAskBar';
import { InlineTextEditor } from '@/features/editor/components/InlineTextEditor';
import { actionsFor, getSelectionContext, type SelectionAction } from '@/features/editor/lib/selection-actions';
import { Button } from '@/components/ui/button';

export interface SelectionBubbleHandle {
  hidden: boolean;
  contains: (node: Node) => boolean;
  hide: () => void;
  refresh: (suppress: boolean) => void;
  /** 就地 AI 指令输入是否正展开着（⌘K 的 toggle 语义靠它区分「开」和「关」） */
  askOpen: boolean;
  /**
   * 在当前选区/光标处就地展开 AI 指令输入。返回 false 表示这个位置接不住
   * （例如坐标算不出来），调用方应回退到 ⌘K 模态面板。
   */
  openAsk: () => boolean;
}

/** 浮窗形态：按钮排 / 就地 AI 指令输入 / 直接改写选区文字 */
type BubbleView = 'actions' | 'ask' | 'edit';

/**
 * 选区浮动条。默认是一排上下文相关的快捷动作，点 Ask AI（或 ⌘K）后**原地**展开成
 * AI 指令输入框——不弹模态，选区高亮不断，用户视线不用离开正文。
 */
export const SelectionBubble = forwardRef<
  SelectionBubbleHandle,
  { editor: Editor; revision: number; bounds: () => DOMRect; onAsk: () => void; onQuickAction: (prompt: string, mode?: 'ask' | 'agent') => void; customActions?: SelectionAction[] }
>(function SelectionBubble({ editor, bounds, onAsk, onQuickAction, customActions = [] }, ref) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [view, setViewState] = useState<BubbleView>('actions');
  // 形态同时存一份 ref：openAsk 是在键盘处理器里同步调的，紧随其后的 ProseMirror
  // 事务会同步回调 refresh()，那时 React 还没重渲染，只读 state 会拿到上一帧的
  // 'actions' 而把刚打开的输入框关掉。
  const viewRef = useRef<BubbleView>('actions');
  function setView(next: BubbleView): void {
    viewRef.current = next;
    setViewState(next);
  }
  const [askTarget, setAskTarget] = useState<AskTarget>('selection');
  const rootRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<{ from: number; to: number }>({ from: 0, to: 0 });
  const anchorRef = useRef<{ selTop: number; selBottom: number; centerX: number } | null>(null);

  function hide(): void {
    setPos(null);
    setView('actions');
  }

  /** 把 [from,to] 的屏幕坐标记进 anchorRef；坐标算不出来（节点还没渲染）时返回 false */
  function measure(from: number, to: number): boolean {
    let start: { top: number; bottom: number; left: number };
    let end: { top: number; bottom: number; left: number };
    try {
      start = editor.view.coordsAtPos(from);
      end = editor.view.coordsAtPos(to);
    } catch {
      return false;
    }
    rangeRef.current = { from, to };
    anchorRef.current = {
      selTop: Math.min(start.top, end.top),
      selBottom: Math.max(start.bottom, end.bottom),
      centerX: (start.left + end.left) / 2,
    };
    return true;
  }

  function refresh(suppress: boolean): void {
    if (suppress) return hide();
    // 就地输入框拿着焦点时 ProseMirror 会报选区变化，这时候重算会把输入框关掉
    if (viewRef.current === 'ask') return;
    const { from, to, empty } = editor.state.selection;
    if (empty || !editor.state.doc.textBetween(from, to, '\n').trim()) return hide();
    if (!measure(from, to)) return hide();

    setView('actions');
    // 浮窗此前是隐藏（unmount）状态，rootRef 还没有真实尺寸，这里先按估算尺寸给个初始位置，
    // 等浮窗真正挂载出内容后，下面的 useLayoutEffect 会用测量到的真实尺寸再校正一次，避免因为
    // 「按钮数量不同导致宽度差很多」而把浮窗算到编辑器外面去。
    const rect = rootRef.current?.getBoundingClientRect();
    setPos(place(rect?.width ?? 220, rect?.height ?? 40));
  }

  /** ⌘K / 斜杠的落点：有选区就针对选区，光标空段落就针对这个位置 */
  function openAsk(): boolean {
    const { from, to, empty } = editor.state.selection;
    const hasText = !empty && !!editor.state.doc.textBetween(from, to, '\n').trim();
    // 光标压根不在正文里时没有「就地」可言（位置会落在文档开头），交给模态面板
    if (!hasText && !editor.isFocused) return false;
    if (!measure(from, to)) return false;
    setAskTarget(hasText ? 'selection' : 'cursor');
    setView('ask');
    setPos(place(rootRef.current?.getBoundingClientRect().width ?? 420, 200));
    return true;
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
    askOpen: pos != null && viewRef.current === 'ask',
    hide,
    refresh,
    openAsk,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [pos, view]);

  // 浮窗内容（按钮数量、是否展开成输入框）会变，挂载前用的是估算尺寸；挂载后用真实测量尺寸
  // 重新校正一次位置，在浏览器绘制前同步执行，不会有肉眼可见的跳动。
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
  // 就地面板比按钮排能装得下更多东西，把 ⌘K 面板里的整篇文档级动作也一并给出来
  const askActions = [
    ...actionsFor(ctx ? 'bubble' : 'palette', ctx),
    ...actionsFor('palette', ctx).filter((a) => !a.needsSelection),
    ...customActions.filter((a) => !a.needsSelection || ctx),
  ].filter((a, i, list) => list.findIndex((b) => b.id === a.id) === i);

  return (
    <div
      ref={rootRef}
      className={`bubble fixed z-[100] -translate-x-1/2 rounded-xl bg-[#1e2230] shadow-ed-lg ${
        view === 'ask' ? 'p-2' : 'flex items-center gap-[3px] p-1.5'
      }`}
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {view === 'ask' ? (
        <InlineAskBar
          target={askTarget}
          selectionLength={ctx?.length ?? 0}
          actions={askActions}
          onRun={(prompt, mode) => {
            hide();
            onQuickAction(prompt, mode);
          }}
          onCancel={() => {
            // 有选区就退回按钮排，光标态本来就没有按钮排可退，直接收掉
            if (ctx) setView('actions');
            else hide();
            editor.commands.focus();
          }}
        />
      ) : view === 'edit' ? (
        <InlineTextEditor
          initialText={editor.state.doc.textBetween(rangeRef.current.from, rangeRef.current.to, '\n')}
          onSave={saveEdit}
          onCancel={() => setView('actions')}
        />
      ) : (
        <>
          <Button
            type="button"
            size="sm"
            className="ask gap-1.5 bg-[image:var(--ed-grad)] text-white transition-[filter] hover:bg-[image:var(--ed-grad)] hover:brightness-110"
            onClick={() => {
              if (!openAsk()) {
                hide();
                onAsk();
              }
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
              onClick={() => setView('edit')}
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
                if (a.prompt) onQuickAction(a.prompt, a.mode ?? 'agent');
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
