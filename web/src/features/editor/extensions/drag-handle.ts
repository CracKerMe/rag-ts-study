import { Extension } from '@tiptap/core';
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

/**
 * 块级拖拽手柄。
 *
 * 鼠标移到正文某个顶层块上时，块左侧浮出一个小手柄；按住它就能把整块拖到别处。
 * 这是 Notion 之后大家默认编辑器就该有的能力——之前这里只能靠剪切再粘贴来调顺序，
 * 长文调结构极其难受。
 *
 * 官方的 @tiptap-pro/extension-drag-handle 是付费包，所以自己实现：
 * 一个常驻的浮动 DOM + ProseMirror 原生的拖放通道（view.dragging），
 * 拖放本身完全交给 ProseMirror，我们只负责「选中哪一块」和「手柄放哪儿」。
 */
const dragHandleKey = new PluginKey('dragHandle');

/** 手柄与块左边缘的间距 */
const OFFSET_X = 30;

function topLevelPosAt(view: EditorView, x: number, y: number): number | null {
  const found = view.posAtCoords({ left: x, top: y });
  if (!found) return null;
  const $pos = view.state.doc.resolve(found.inside >= 0 ? found.inside : found.pos);
  if ($pos.depth === 0) return found.inside >= 0 ? found.inside : null;
  return $pos.before(1);
}

export const DragHandle = Extension.create({
  name: 'dragHandle',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: dragHandleKey,
        view: (view) => {
          const handle = document.createElement('div');
          handle.className = 'ed-drag-handle';
          handle.setAttribute('draggable', 'true');
          handle.setAttribute('aria-label', '拖动以调整这一块的位置');
          handle.title = '拖动调整位置';
          handle.innerHTML =
            '<svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true"><circle cx="2.5" cy="3" r="1.3"/><circle cx="7.5" cy="3" r="1.3"/><circle cx="2.5" cy="8" r="1.3"/><circle cx="7.5" cy="8" r="1.3"/><circle cx="2.5" cy="13" r="1.3"/><circle cx="7.5" cy="13" r="1.3"/></svg>';
          document.body.appendChild(handle);

          /** 手柄当前指向哪一个顶层块 */
          let blockPos: number | null = null;
          let hideTimer: ReturnType<typeof setTimeout> | null = null;

          function hide(): void {
            handle.style.opacity = '0';
            handle.style.pointerEvents = 'none';
          }

          function showFor(pos: number): void {
            const dom = view.nodeDOM(pos);
            if (!(dom instanceof HTMLElement)) return hide();
            const rect = dom.getBoundingClientRect();
            if (rect.height === 0) return hide();
            blockPos = pos;
            handle.style.top = `${rect.top + Math.min(4, rect.height / 2 - 8)}px`;
            handle.style.left = `${rect.left - OFFSET_X}px`;
            handle.style.opacity = '1';
            handle.style.pointerEvents = 'auto';
          }

          function onMouseMove(e: MouseEvent): void {
            if (hideTimer) {
              clearTimeout(hideTimer);
              hideTimer = null;
            }
            const pos = topLevelPosAt(view, e.clientX, e.clientY);
            if (pos === null) return hide();
            showFor(pos);
          }

          function onMouseLeave(): void {
            // 延一拍再收：鼠标从正文移到手柄上的那一瞬间会先触发 leave
            hideTimer = setTimeout(hide, 180);
          }

          handle.addEventListener('mouseenter', () => {
            if (hideTimer) {
              clearTimeout(hideTimer);
              hideTimer = null;
            }
          });
          handle.addEventListener('mouseleave', onMouseLeave);

          handle.addEventListener('mousedown', (e) => {
            // 按下手柄先把整块选中：拖动过程中的「被拖的东西」就是这个选区
            if (blockPos === null) return;
            e.preventDefault();
            view.focus();
            view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, blockPos)));
          });

          handle.addEventListener('dragstart', (e) => {
            if (blockPos === null || !e.dataTransfer) return;
            const selection = NodeSelection.create(view.state.doc, blockPos);
            view.dispatch(view.state.tr.setSelection(selection));
            const slice = selection.content();
            const { dom, text } = view.serializeForClipboard(slice);
            e.dataTransfer.clearData();
            e.dataTransfer.setData('text/html', dom.innerHTML);
            e.dataTransfer.setData('text/plain', text);
            e.dataTransfer.effectAllowed = 'move';
            // 交给 ProseMirror 自己的拖放通道：落点计算、位置映射、撤销都由它负责
            view.dragging = { slice, move: true };
            hide();
          });

          handle.addEventListener('dragend', () => {
            view.dragging = null;
          });

          view.dom.addEventListener('mousemove', onMouseMove);
          view.dom.addEventListener('mouseleave', onMouseLeave);
          window.addEventListener('scroll', hide, true);

          hide();

          return {
            update: () => {
              // 文档变了之后原来的坐标可能已经不指向同一个块了，先收起来等下一次 mousemove
              if (blockPos !== null && blockPos > view.state.doc.content.size) hide();
            },
            destroy: () => {
              view.dom.removeEventListener('mousemove', onMouseMove);
              view.dom.removeEventListener('mouseleave', onMouseLeave);
              window.removeEventListener('scroll', hide, true);
              if (hideTimer) clearTimeout(hideTimer);
              handle.remove();
            },
          };
        },
      }),
    ];
  },
});
