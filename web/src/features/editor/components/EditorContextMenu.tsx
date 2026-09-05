import type { Editor } from '@tiptap/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { placeBubble } from '@/features/editor/lib/bubble-place';
import { MOD } from '@/lib/dom';

export interface ContextMenuActions {
  /** 插入 / 编辑链接（⌘K 同一条路径） */
  onSetLink: () => void;
  /** 就地问 AI；接不住时返回 false，菜单里就不显示这一项 */
  onAskAI: () => boolean;
  /** 待审阅改动的数量与处置 */
  review: {
    count: () => number;
    accept: () => void;
    reject: () => void;
  };
}

interface Item {
  key: string;
  label: string;
  hint?: string;
  danger?: boolean;
  run: () => void;
}

const SEP = 'separator' as const;
type Row = Item | typeof SEP;

/**
 * 正文右键菜单。
 *
 * 之前右键出来的是浏览器原生菜单（后退 / 重新加载 / 检查）——在一个文档编辑器里
 * 这三项没有一项用得上，而真正该在右键里的东西（表格加行删列、加链接、处理这处改动）
 * 一个都没有。这里换成按上下文组装的菜单：光标在表格里才出行列操作，
 * 有待审阅改动才出采纳/拒绝。
 *
 * 按住 Shift 右键仍然放行浏览器原生菜单，留一条「我就是要用检查元素」的后路。
 *
 * 没有「粘贴」：浏览器不允许网页在自定义菜单里读剪贴板，
 * 与其放一个点了没反应的按钮，不如把快捷键写在别处（帮助弹窗里有）。
 */
export function EditorContextMenu({
  editor,
  bounds,
  actions,
}: {
  editor: Editor | null;
  bounds: () => DOMRect;
  actions: ContextMenuActions;
}) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef({ selTop: 0, selBottom: 0, centerX: 0 });
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;

    function onContextMenu(e: MouseEvent): void {
      if (!editor || e.shiftKey) return; // Shift+右键 = 浏览器原生菜单
      e.preventDefault();

      // 右键点在选区之外时，先把光标挪过去 —— 所有成熟编辑器都是这个行为，
      // 否则「右键某个表格单元格」操作的其实是别处的光标
      const coords = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
      const { from, to } = editor.state.selection;
      if (coords && (coords.pos < from || coords.pos > to)) {
        editor.commands.setTextSelection(coords.pos);
      }

      setRows(buildRows(editor, actionsRef.current));
      anchorRef.current = { selTop: e.clientY, selBottom: e.clientY, centerX: e.clientX };
      // 先按估算尺寸摆一次，挂载后 useLayoutEffect 再用真实尺寸校正
      setPos(place(220, 240));
    }

    function place(width: number, height: number): { left: number; top: number } {
      const next = placeBubble(anchorRef.current, bounds(), { width, height }, { width: window.innerWidth, height: window.innerHeight });
      // 菜单习惯上从鼠标右下角展开，不像浮窗那样居中；放不下时 placeBubble 已经夹回去了
      return { left: Math.max(next.left, Math.min(anchorRef.current.centerX, window.innerWidth - width - 8)), top: next.top };
    }

    dom.addEventListener('contextmenu', onContextMenu);
    return () => dom.removeEventListener('contextmenu', onContextMenu);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, bounds]);

  // 点别处 / 按 Esc / 滚动都收起来
  useEffect(() => {
    if (!pos) return;
    const close = (): void => setPos(null);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('scroll', close, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('scroll', close, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [pos]);

  useLayoutEffect(() => {
    if (!pos || !rootRef.current || !editor) return;
    const rect = rootRef.current.getBoundingClientRect();
    const next = placeBubble(anchorRef.current, bounds(), { width: rect.width, height: rect.height }, { width: window.innerWidth, height: window.innerHeight });
    const left = Math.max(next.left, Math.min(anchorRef.current.centerX, window.innerWidth - rect.width - 8));
    if (Math.abs(left - pos.left) > 0.5 || Math.abs(next.top - pos.top) > 0.5) setPos({ left, top: next.top });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos?.left, pos?.top, rows.length]);

  if (!pos || !editor) return null;

  return (
    <div
      ref={rootRef}
      className="fixed z-[110] min-w-[196px] rounded-lg border border-ed-border bg-ed-panel p-1 shadow-ed-lg"
      style={{ left: pos.left, top: pos.top }}
      // 菜单自己的 mousedown 不能冒到 document 上，否则点第一下就把自己关了；
      // preventDefault 是为了保住正文里的选区（复制/剪切靠它）
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onContextMenu={(e) => e.preventDefault()}
      role="menu"
    >
      {rows.map((row, i) =>
        row === SEP ? (
          <div key={`sep-${i}`} className="my-1 h-px bg-ed-border-soft" />
        ) : (
          <button
            key={row.key}
            type="button"
            role="menuitem"
            className={`flex w-full items-center gap-3 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors hover:bg-ed-panel-sunk focus-visible:bg-ed-panel-sunk focus-visible:outline-none ${
              row.danger ? 'text-ed-danger' : 'text-ed-text'
            }`}
            onClick={() => {
              setPos(null);
              row.run();
            }}
          >
            <span className="flex-1 truncate">{row.label}</span>
            {row.hint && <span className="flex-none text-[11.5px] text-ed-text-secondary">{row.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}

function buildRows(editor: Editor, actions: ContextMenuActions): Row[] {
  const rows: Row[] = [];
  const hasSelection = !editor.state.selection.empty;

  if (hasSelection) {
    rows.push(
      { key: 'copy', label: '复制', hint: `${MOD}C`, run: () => document.execCommand('copy') },
      { key: 'cut', label: '剪切', hint: `${MOD}X`, run: () => document.execCommand('cut') },
      SEP,
    );
  }

  rows.push({ key: 'ask', label: '问 AI', hint: `${MOD}⇧K`, run: () => void actions.onAskAI() });
  rows.push({
    key: 'link',
    label: editor.isActive('link') ? '编辑链接' : '插入链接',
    hint: `${MOD}K`,
    run: actions.onSetLink,
  });
  if (hasSelection) {
    rows.push({ key: 'clearFormat', label: '清除格式', run: () => editor.chain().focus().unsetAllMarks().clearNodes().run() });
  }

  if (editor.isActive('table')) {
    rows.push(
      SEP,
      { key: 'rowBefore', label: '在上方插入行', run: () => editor.chain().focus().addRowBefore().run() },
      { key: 'rowAfter', label: '在下方插入行', run: () => editor.chain().focus().addRowAfter().run() },
      { key: 'colBefore', label: '在左侧插入列', run: () => editor.chain().focus().addColumnBefore().run() },
      { key: 'colAfter', label: '在右侧插入列', run: () => editor.chain().focus().addColumnAfter().run() },
      { key: 'delRow', label: '删除本行', danger: true, run: () => editor.chain().focus().deleteRow().run() },
      { key: 'delCol', label: '删除本列', danger: true, run: () => editor.chain().focus().deleteColumn().run() },
      { key: 'delTable', label: '删除整个表格', danger: true, run: () => editor.chain().focus().deleteTable().run() },
    );
  }

  if (actions.review.count() > 0) {
    rows.push(
      SEP,
      { key: 'accept', label: '采纳这处改动', hint: `${MOD}↩`, run: actions.review.accept },
      { key: 'reject', label: '拒绝这处改动', hint: `${MOD}⌫`, danger: true, run: actions.review.reject },
    );
  }

  return rows;
}
