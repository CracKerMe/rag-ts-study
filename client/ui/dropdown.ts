import { $$ } from '../lib/dom.js';

/**
 * Toolbar 分组下拉（不带状态的多按钮折叠成一个带 label 的触发器）。
 *
 * 结构约定（HTML 声明式，JS 只做行为）：
 *   <div class="drop" data-drop>
 *     <button class="drop-trigger" data-drop-trigger aria-haspopup="menu" aria-expanded="false">
 *       <span class="drop-label" data-drop-label>初始 label</span>
 *       <svg class="drop-chev">…</svg>
 *     </button>
 *     <div class="drop-menu" role="menu" hidden>
 *       <button class="drop-item" data-cmd="…" role="menuitem">…</button>
 *     </div>
 *   </div>
 *
 * 职责边界：
 * - 只负责「打开 / 关闭 / 互斥 / 键盘导航 / 外部点击收起」这些行为；
 * - 命令的执行仍由 bindToolbar 的 button[data-cmd] 委托统一处理；
 * - label 的「当前状态」同步交给 refreshDropdowns：菜单项身上的 .active
 *   类是 bindToolbar 刷出来的，这里只读取它并回写到触发器，不重复判断命令状态。
 */

interface DropRef {
  drop: HTMLElement;
  trigger: HTMLButtonElement;
  menu: HTMLElement;
  /** 触发器 label 的初始 HTML，无命中状态时恢复它 */
  initialLabel: string;
  /** 挂在该下拉上的监听器，cleanup 时成对移除 */
  handlers: Array<[EventTarget, string, EventListener]>;
}

const refs = new WeakMap<HTMLElement, DropRef>();

function collect(scope: HTMLElement): DropRef[] {
  return $$<HTMLElement>('[data-drop]', scope).map((drop) => {
    const existing = refs.get(drop);
    if (existing) return existing;
    const trigger = drop.querySelector<HTMLButtonElement>('[data-drop-trigger]')!;
    const menu = drop.querySelector<HTMLElement>('.drop-menu')!;
    const label = drop.querySelector<HTMLElement>('[data-drop-label]')!;
    const ref: DropRef = { drop, trigger, menu, initialLabel: label.innerHTML, handlers: [] };
    refs.set(drop, ref);
    return ref;
  });
}

function on(
  ref: DropRef,
  target: EventTarget,
  type: string,
  handler: EventListener,
  options?: AddEventListenerOptions,
): void {
  target.addEventListener(type, handler, options);
  ref.handlers.push([target, type, handler]);
}

/**
 * 绑定全部下拉的行为。返回 cleanup：关闭所有下拉并解绑监听。
 * 同一时刻至多一个下拉打开（菜单互斥）。
 */
export function initDropdowns(scope: HTMLElement): () => void {
  const refsList = collect(scope);
  let openRef: DropRef | null = null;

  const setOpen = (ref: DropRef | null): void => {
    if (openRef) {
      openRef.menu.hidden = true;
      openRef.trigger.setAttribute('aria-expanded', 'false');
    }
    openRef = ref;
    if (ref) {
      ref.menu.hidden = false;
      ref.trigger.setAttribute('aria-expanded', 'true');
    }
  };
  const closeAll = (): void => setOpen(null);

  const onTriggerClick = (ref: DropRef): void => {
    setOpen(openRef === ref ? null : ref);
  };
  const onTriggerKeydown = (ref: DropRef, e: KeyboardEvent): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    setOpen(ref);
    const items = $$<HTMLButtonElement>('button[data-cmd]', ref.menu);
    if (items.length === 0) return;
    items[e.key === 'ArrowDown' ? 0 : items.length - 1].focus();
  };
  const onMenuKeydown = (ref: DropRef, e: KeyboardEvent): void => {
    const items = $$<HTMLButtonElement>('button[data-cmd]', ref.menu);
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const next = index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
      items[next].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(null);
      ref.trigger.focus();
    } else if (e.key === 'Tab') {
      setOpen(null);
    }
  };

  refsList.forEach((ref) => {
    on(ref, ref.trigger, 'click', () => onTriggerClick(ref));
    on(ref, ref.trigger, 'keydown', (e) => onTriggerKeydown(ref, e as KeyboardEvent));
    on(ref, ref.menu, 'keydown', (e) => onMenuKeydown(ref, e as KeyboardEvent));
    // 点中任意菜单项（button[data-cmd]）后收起；命令本身由 bindToolbar 的委托执行
    on(ref, ref.menu, 'click', (e) => {
      if ((e.target as HTMLElement).closest('button[data-cmd]')) setOpen(null);
    });
  });

  // 捕获阶段监听，保证先于 main.ts 的 Escape 浮层处理；仅当下拉打开时才拦截
  const onDocKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && openRef) {
      e.stopPropagation();
      const closing = openRef;
      setOpen(null);
      closing.trigger.focus();
    }
  };
  // 点击下拉外任意处收起（mousedown 先于 click，避免与触发器切换逻辑打架）
  const onDocMousedown = (e: MouseEvent): void => {
    if (openRef && !openRef.drop.contains(e.target as Node)) setOpen(null);
  };
  document.addEventListener('keydown', onDocKeydown, true);
  document.addEventListener('mousedown', onDocMousedown);

  return () => {
    closeAll();
    document.removeEventListener('keydown', onDocKeydown, true);
    document.removeEventListener('mousedown', onDocMousedown);
    refsList.forEach((ref) => {
      ref.handlers.forEach(([target, type, fn]) => target.removeEventListener(type, fn));
      ref.handlers.length = 0;
    });
  };
}

/**
 * 依据菜单项当前的 .active 状态同步触发器 label 与高亮。
 * 必须在 bindToolbar 的 refresh 之后调用（它负责给 button[data-cmd] 刷 .active）。
 *
 * - 命中：把该项的图标（.drop-ic）克隆进 label，触发器加 .active；
 * - 未命中：恢复触发器初始 label，去掉 .active。
 */
export function refreshDropdowns(scope: HTMLElement): void {
  collect(scope).forEach(({ drop, trigger, menu, initialLabel }) => {
    const label = drop.querySelector<HTMLElement>('[data-drop-label]');
    if (!label) return;
    const hit = $$<HTMLButtonElement>('button[data-cmd]', menu).find((item) => item.classList.contains('active'));
    const ic = hit?.querySelector('.drop-ic');
    if (hit && ic) {
      label.replaceChildren(ic.cloneNode(true));
      trigger.classList.add('active');
    } else {
      label.innerHTML = initialLabel;
      trigger.classList.remove('active');
    }
  });
}
