import { useEffect, useRef, useState } from "react";
import { useEventListener } from "@/hooks/useEventListener";

const WIDTH_KEY = "agent-editor:rail-width";
const DEFAULT_W = 400;
const MIN_W = 300;
const MAX_W = 720;
/** 正文至少留这么宽：再往下拖，编辑区就窄到没法读一行完整的句子了 */
const MIN_EDITOR_W = 520;
const STEP = 16;
const STEP_FAST = 64;

function readStored(): number | null {
  try {
    const raw = localStorage.getItem(WIDTH_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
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

function clampWidth(w: number, maxW: number): number {
  return Math.round(Math.min(maxW, Math.max(MIN_W, w)));
}

/** 文档区与 Agent 侧栏之间的宽度拖拽条。宽度写在 :root 的 --rail-w 上。 */
export function useRailWidth(onResize?: () => void): {
  handleRef: React.RefObject<HTMLDivElement | null>;
} {
  const handleRef = useRef<HTMLDivElement>(null);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  // 响应式 max width
  const [maxW, setMaxW] = useState(() =>
    Math.max(MIN_W, Math.min(MAX_W, window.innerWidth - MIN_EDITOR_W)),
  );

  useEventListener(window, "resize", () => {
    setMaxW(Math.max(MIN_W, Math.min(MAX_W, window.innerWidth - MIN_EDITOR_W)));
  });

  // 用 ref 追踪可变状态，避免闭包陷阱
  const widthRef = useRef(readStored() ?? DEFAULT_W);
  const draggingRef = useRef(false);
  const startXRef = useRef(0);
  const startWRef = useRef(0);

  const applyWidth = (next: number, notify = true): void => {
    const clamped = clampWidth(next, maxW);
    widthRef.current = clamped;
    document.documentElement.style.setProperty("--rail-w", `${clamped}px`);
    handleRef.current?.setAttribute("aria-valuenow", String(clamped));
    handleRef.current?.setAttribute("aria-valuemax", String(maxW));
    if (notify) onResizeRef.current?.();
  };

  // 初始化 aria 属性
  useEffect(() => {
    const handle = handleRef.current;
    if (!handle) return;
    handle.setAttribute("aria-valuemin", String(MIN_W));
    const stored = readStored();
    if (stored == null)
      handle.setAttribute("aria-valuenow", String(widthRef.current));
    else applyWidth(stored, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 拖拽时 body 加 rail-resizing 类，卸载时清理
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    if (resizing) document.body.classList.add("rail-resizing");
    else document.body.classList.remove("rail-resizing");
    return () => document.body.classList.remove("rail-resizing");
  }, [resizing]);

  // ---- 事件处理 ----

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    draggingRef.current = true;
    startXRef.current = e.clientX;
    startWRef.current = widthRef.current;
    handleRef.current?.setPointerCapture?.(e.pointerId);
    setResizing(true);
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (!draggingRef.current) return;
    applyWidth(startWRef.current - (e.clientX - startXRef.current));
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    handleRef.current?.releasePointerCapture?.(e.pointerId);
    setResizing(false);
    store(widthRef.current);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    const step = e.shiftKey ? STEP_FAST : STEP;
    if (e.key === "ArrowLeft") applyWidth(widthRef.current + step);
    else if (e.key === "ArrowRight") applyWidth(widthRef.current - step);
    else if (e.key === "Home") applyWidth(DEFAULT_W);
    else return;
    e.preventDefault();
    store(widthRef.current);
  };

  const onDblClick = (): void => {
    applyWidth(DEFAULT_W);
    store(widthRef.current);
  };

  // ---- 挂载事件 ----

  const handle = handleRef;
  useEventListener(handle, "pointerdown", onPointerDown);
  useEventListener(handle, "pointermove", onPointerMove);
  useEventListener(handle, "pointerup", onPointerUp);
  useEventListener(handle, "pointercancel", onPointerUp);
  useEventListener(handle, "keydown", onKeyDown);
  useEventListener(handle, "dblclick", onDblClick);

  // window resize 时重新 clamp（如果存了宽度）
  useEventListener(window, "resize", () => {
    const stored = readStored();
    if (stored == null) return;
    applyWidth(widthRef.current);
  });

  return { handleRef };
}
