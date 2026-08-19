/**
 * 文档区与 Agent 侧栏之间的宽度拖拽条。
 *
 * 宽度写在 :root 的 --rail-w 上（侧栏本来就用它），拖拽时改这一个变量，
 * 布局其余部分（flex:1 的正文、窄屏抽屉）不用做任何配合。
 */

const WIDTH_KEY = 'agent-editor:rail-width';
const DEFAULT_W = 400;
const MIN_W = 300;
const MAX_W = 720;
/** 正文至少留这么宽：再往下拖，编辑区就窄到没法读一行完整的句子了 */
const MIN_EDITOR_W = 520;

const STEP = 16;
const STEP_FAST = 64;

function maxWidth(): number {
  return Math.max(MIN_W, Math.min(MAX_W, window.innerWidth - MIN_EDITOR_W));
}

function clampWidth(w: number): number {
  return Math.round(Math.min(maxWidth(), Math.max(MIN_W, w)));
}

function readStored(): number | null {
  try {
    const raw = localStorage.getItem(WIDTH_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? clampWidth(n) : null;
  } catch {
    return null; // 隐私模式下读不到，用默认宽度即可
  }
}

function store(w: number): void {
  try {
    localStorage.setItem(WIDTH_KEY, String(w));
  } catch {
    /* 存不下不影响本次会话 */
  }
}

export interface RailResizeOptions {
  /** 宽度变化后触发；用于重排依赖编辑区尺寸的浮层 */
  onResize?: (width: number) => void;
}

export interface RailResizer {
  readonly width: number;
  reset(): void;
  cleanup(): void;
}

export function setupRailResize(handle: HTMLElement, options: RailResizeOptions = {}): RailResizer {
  let width = readStored() ?? DEFAULT_W;
  let dragging = false;
  let startX = 0;
  let startW = width;

  function apply(next: number, notify = true): void {
    width = clampWidth(next);
    document.documentElement.style.setProperty('--rail-w', `${width}px`);
    handle.setAttribute('aria-valuenow', String(width));
    handle.setAttribute('aria-valuemax', String(maxWidth()));
    if (notify) options.onResize?.(width);
  }

  handle.setAttribute('aria-valuemin', String(MIN_W));
  // 没存过就沿用样式表里的响应式默认值，不写死 inline 变量
  if (readStored() != null) apply(width, false);
  else handle.setAttribute('aria-valuenow', String(width));

  function onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    startX = e.clientX;
    startW = width;
    handle.setPointerCapture?.(e.pointerId);
    document.body.classList.add('rail-resizing');
  }

  function onPointerMove(e: PointerEvent): void {
    if (!dragging) return;
    // 手柄在侧栏左侧：往左拖 = 侧栏变宽
    apply(startW - (e.clientX - startX));
  }

  function onPointerUp(e: PointerEvent): void {
    if (!dragging) return;
    dragging = false;
    handle.releasePointerCapture?.(e.pointerId);
    document.body.classList.remove('rail-resizing');
    store(width);
  }

  function onKeyDown(e: KeyboardEvent): void {
    const step = e.shiftKey ? STEP_FAST : STEP;
    if (e.key === 'ArrowLeft') apply(width + step);
    else if (e.key === 'ArrowRight') apply(width - step);
    else if (e.key === 'Home') apply(DEFAULT_W);
    else return;
    e.preventDefault();
    store(width);
  }

  function onDblClick(): void {
    apply(DEFAULT_W);
    store(width);
  }

  // 窗口变窄时旧宽度可能已经越界，重新夹一次；没存过偏好就交还给样式表
  function onWindowResize(): void {
    if (readStored() == null) return;
    apply(width);
  }

  handle.addEventListener('pointerdown', onPointerDown);
  handle.addEventListener('pointermove', onPointerMove);
  handle.addEventListener('pointerup', onPointerUp);
  handle.addEventListener('pointercancel', onPointerUp);
  handle.addEventListener('keydown', onKeyDown);
  handle.addEventListener('dblclick', onDblClick);
  window.addEventListener('resize', onWindowResize);

  return {
    get width() {
      return width;
    },
    reset: onDblClick,
    cleanup() {
      handle.removeEventListener('pointerdown', onPointerDown);
      handle.removeEventListener('pointermove', onPointerMove);
      handle.removeEventListener('pointerup', onPointerUp);
      handle.removeEventListener('pointercancel', onPointerUp);
      handle.removeEventListener('keydown', onKeyDown);
      handle.removeEventListener('dblclick', onDblClick);
      window.removeEventListener('resize', onWindowResize);
      document.body.classList.remove('rail-resizing');
    },
  };
}
