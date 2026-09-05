import type { Editor } from '@tiptap/core';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { SparkleIcon } from '@phosphor-icons/react';
import { InlineAskBar, type AskTarget } from '@/features/editor/components/InlineAskBar';
import { InlineTextEditor } from '@/features/editor/components/InlineTextEditor';
import { placeBubble, type BubbleAnchor } from '@/features/editor/lib/bubble-place';
import { actionsFor, getSelectionContext, type SelectionAction } from '@/features/editor/lib/selection-actions';
import { Button } from '@/components/ui/button';

export interface SelectionBubbleHandle {
  hidden: boolean;
  contains: (node: Node) => boolean;
  hide: () => void;
  refresh: (suppress: boolean) => void;
  /** 就地 AI 指令输入是否正展开着（⌘⇧K 的 toggle 语义靠它区分「开」和「关」） */
  askOpen: boolean;
  /**
   * 在当前选区/光标处就地展开 AI 指令输入。返回 false 表示这个位置接不住
   * （例如坐标算不出来），调用方应回退到模态面板。
   */
  openAsk: () => boolean;
}

/** 浮窗形态：按钮排 / 就地 AI 指令输入 / 直接改写选区文字 */
type BubbleView = 'actions' | 'ask' | 'edit';

/** 按钮排最多摆几个动作：再多就会宽到盖住半屏，剩下的收进「更多」里 */
const MAX_INLINE_ACTIONS = 4;
/** 选区稳定多久才弹浮窗：Shift+方向键连选、鼠标微调选区时不该一直跳 */
const SETTLE_MS = 120;

/**
 * 选区浮动条。默认是一排上下文相关的快捷动作，点 Ask AI（或快捷键）后**原地**展开成
 * AI 指令输入框——不弹模态，选区高亮不断，用户视线不用离开正文。
 *
 * 三条「不碍事」的硬规则（都是之前踩过的坑）：
 * 1. 鼠标还按着（正在拖选）时绝不出现，松手才结算；
 * 2. 宽度封顶 + 允许换行 + 按左上角定位，永远不越出正文栏；
 * 3. 页面滚动时跟着选区走，锚点滚出可视区就自己收起来。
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
  const anchorRef = useRef<BubbleAnchor | null>(null);
  const placementRef = useRef<'above' | 'below'>('above');
  /** 鼠标是否正按在正文里（拖选进行中） */
  const draggingRef = useRef(false);
  /** 最近一次 refresh 的 suppress 值，松开鼠标补算时要用同一套条件 */
  const suppressRef = useRef(false);
  const settleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 滚动回调里要读最新的 pos，但那个 effect 只在 editor 变化时重建，只能走 ref */
  const posRef = useRef<{ left: number; top: number } | null>(null);

  posRef.current = pos;

  function clearSettle(): void {
    if (settleRef.current) clearTimeout(settleRef.current);
    settleRef.current = null;
  }

  function hide(): void {
    clearSettle();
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

  /** 真正结算一次显示：选区没内容就收起来，有内容就量位置弹出来 */
  function settle(): void {
    if (viewRef.current === 'ask') return;
    const { from, to, empty } = editor.state.selection;
    if (empty || !editor.state.doc.textBetween(from, to, '\n').trim()) return hide();
    if (!measure(from, to)) return hide();

    setView('actions');
    // 浮窗此前是隐藏（unmount）状态，rootRef 还没有真实尺寸，这里先按估算尺寸给个初始位置，
    // 等浮窗真正挂载出内容后，下面的 useLayoutEffect 会用测量到的真实尺寸再校正一次。
    const rect = rootRef.current?.getBoundingClientRect();
    setPos(place(rect?.width ?? 320, rect?.height ?? 40));
  }

  function refresh(suppress: boolean): void {
    suppressRef.current = suppress;
    if (suppress) return hide();
    if (viewRef.current === 'ask') return;
    // 拖选还没松手：先收起来，mouseup 时再统一结算，避免浮窗跟着鼠标乱跳还挡住正在选的字
    if (draggingRef.current) return hide();

    const { from, to, empty } = editor.state.selection;
    // 选区塌成光标时立刻收（拖一个 120ms 的尾巴会让人觉得浮窗「赖着不走」）
    if (empty || !editor.state.doc.textBetween(from, to, '\n').trim()) return hide();

    clearSettle();
    settleRef.current = setTimeout(settle, SETTLE_MS);
  }

  /** 快捷键 / 斜杠的落点：有选区就针对选区，光标空段落就针对这个位置 */
  function openAsk(): boolean {
    const { from, to, empty } = editor.state.selection;
    const hasText = !empty && !!editor.state.doc.textBetween(from, to, '\n').trim();
    // 光标压根不在正文里时没有「就地」可言（位置会落在文档开头），交给模态面板
    if (!hasText && !editor.isFocused) return false;
    if (!measure(from, to)) return false;
    clearSettle();
    setAskTarget(hasText ? 'selection' : 'cursor');
    setView('ask');
    setPos(place(rootRef.current?.getBoundingClientRect().width ?? 420, 200));
    return true;
  }

  /** 依据选区锚点 + 正文栏与视口的交集，算出浮窗左上角 */
  function place(width: number, height: number): { left: number; top: number } {
    const next = placeBubble(anchorRef.current!, bounds(), { width, height }, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    placementRef.current = next.placement;
    return { left: next.left, top: next.top };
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

  // 拖选期间不弹：mousedown 起进入「拖选中」，mouseup 再按同一套 suppress 条件结算一次。
  // 监听挂在 ProseMirror 的 DOM 上，浮窗自身的点击不会被误判成拖选。
  useEffect(() => {
    const dom = editor.view.dom;
    function onDown(): void {
      draggingRef.current = true;
      hide();
    }
    function onUp(): void {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      refresh(suppressRef.current);
    }
    dom.addEventListener('mousedown', onDown);
    document.addEventListener('mouseup', onUp);
    return () => {
      dom.removeEventListener('mousedown', onDown);
      document.removeEventListener('mouseup', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  // 滚动时跟着选区走（而不是钉死在屏幕上飘到无关内容头上）；锚点滚出可视区就收起来。
  // capture 监听 document 才能收到任意祖先滚动容器的 scroll。
  useEffect(() => {
    let frame = 0;
    function onScroll(): void {
      if (!posRef.current) return;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const { from, to } = rangeRef.current;
        if (!measure(from, to)) return hide();
        const rect = rootRef.current?.getBoundingClientRect();
        const next = placeBubble(anchorRef.current!, bounds(), { width: rect?.width ?? 320, height: rect?.height ?? 40 }, { width: window.innerWidth, height: window.innerHeight });
        if (next.offscreen) return hide();
        placementRef.current = next.placement;
        setPos({ left: next.left, top: next.top });
      });
    }
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  useEffect(() => clearSettle, []);

  const ctx = pos ? getSelectionContext(editor) : null;
  const allActions = [...actionsFor('bubble', ctx), ...customActions.filter((a) => !a.needsSelection || ctx)];
  const actions = allActions.slice(0, MAX_INLINE_ACTIONS);
  const hasMore = allActions.length > actions.length;

  // 浮窗内容（按钮数量、是否展开成输入框）会变，挂载前用的是估算尺寸；挂载后用真实测量尺寸
  // 重新校正一次位置，在浏览器绘制前同步执行，不会有肉眼可见的跳动。
  // 依赖收敛到「位置 / 形态 / 按钮数量」——不带依赖会每次渲染都强制一次 layout，打字直接掉帧。
  useLayoutEffect(() => {
    if (!pos || !rootRef.current || !anchorRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const next = place(rect.width, rect.height);
    if (Math.abs(next.left - pos.left) > 0.5 || Math.abs(next.top - pos.top) > 0.5) setPos(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos?.left, pos?.top, view, actions.length, hasMore]);

  if (!pos) return null;

  // 就地面板比按钮排能装得下更多东西，把模态面板里的整篇文档级动作也一并给出来
  const askActions = [
    ...actionsFor(ctx ? 'bubble' : 'palette', ctx),
    ...actionsFor('palette', ctx).filter((a) => !a.needsSelection),
    ...customActions.filter((a) => !a.needsSelection || ctx),
  ].filter((a, i, list) => list.findIndex((b) => b.id === a.id) === i);

  return (
    <div
      ref={rootRef}
      className={`bubble fixed z-[100] max-w-[min(560px,calc(100vw-24px))] rounded-xl bg-[#1e2230] opacity-95 shadow-ed-lg transition-opacity hover:opacity-100 ${
        view === 'ask' ? 'p-2' : 'flex flex-wrap items-center gap-[3px] p-1.5'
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
            <SparkleIcon className="h-3.5 w-3.5" /> Ask AI <kbd className="rounded bg-white/20 px-1 py-px font-sans text-[10.5px] font-bold opacity-85">⌘⇧K</kbd>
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
              title={a.hint}
              onClick={() => {
                hide();
                if (a.prompt) onQuickAction(a.prompt, a.mode ?? 'agent');
              }}
            >
              {a.shortLabel ?? a.label}
            </Button>
          ))}
          {hasMore && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="whitespace-nowrap text-[#dfe2ec] hover:bg-white/14 hover:text-[#dfe2ec]"
              title="展开全部动作"
              onClick={() => {
                if (!openAsk()) {
                  hide();
                  onAsk();
                }
              }}
            >
              更多…
            </Button>
          )}
        </>
      )}
    </div>
  );
});
