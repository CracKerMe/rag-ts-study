import { useEffect, useRef } from 'react';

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
    return null;
  }
}
function store(w: number): void {
  try {
    localStorage.setItem(WIDTH_KEY, String(w));
  } catch {
    /* 存不下不影响本次会话 */
  }
}

/** 文档区与 Agent 侧栏之间的宽度拖拽条。宽度写在 :root 的 --rail-w 上。 */
export function useRailWidth(onResize?: () => void): { handleRef: React.RefObject<HTMLDivElement | null> } {
  const handleRef = useRef<HTMLDivElement>(null);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  useEffect(() => {
    const handle = handleRef.current;
    if (!handle) return;

    let width = readStored() ?? DEFAULT_W;
    let dragging = false;
    let startX = 0;
    let startW = width;

    function apply(next: number, notify = true): void {
      width = clampWidth(next);
      document.documentElement.style.setProperty('--rail-w', `${width}px`);
      handle!.setAttribute('aria-valuenow', String(width));
      handle!.setAttribute('aria-valuemax', String(maxWidth()));
      if (notify) onResizeRef.current?.();
    }

    handle.setAttribute('aria-valuemin', String(MIN_W));
    if (readStored() != null) apply(width, false);
    else handle.setAttribute('aria-valuenow', String(width));

    function onPointerDown(e: PointerEvent): void {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      startX = e.clientX;
      startW = width;
      handle!.setPointerCapture?.(e.pointerId);
      document.body.classList.add('rail-resizing');
    }
    function onPointerMove(e: PointerEvent): void {
      if (!dragging) return;
      apply(startW - (e.clientX - startX));
    }
    function onPointerUp(e: PointerEvent): void {
      if (!dragging) return;
      dragging = false;
      handle!.releasePointerCapture?.(e.pointerId);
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

    return () => {
      handle.removeEventListener('pointerdown', onPointerDown);
      handle.removeEventListener('pointermove', onPointerMove);
      handle.removeEventListener('pointerup', onPointerUp);
      handle.removeEventListener('pointercancel', onPointerUp);
      handle.removeEventListener('keydown', onKeyDown);
      handle.removeEventListener('dblclick', onDblClick);
      window.removeEventListener('resize', onWindowResize);
      document.body.classList.remove('rail-resizing');
    };
  }, []);

  return { handleRef };
}
