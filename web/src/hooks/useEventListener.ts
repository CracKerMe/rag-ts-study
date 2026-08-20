import { useEffect, useRef } from "react";

type MaybeElement = HTMLElement | Window | null;
type RefLike = { readonly current: MaybeElement };

function resolveTarget(
  target: MaybeElement | RefLike,
): HTMLElement | Window | null {
  if (target && typeof target === "object" && "current" in target) {
    return (target as RefLike).current;
  }
  return target as HTMLElement | Window | null;
}

/**
 * 在任意目标（Element / Window / RefObject）上监听事件，自动清理。
 * 比 useDocumentEvent 更通用：支持 ref、window、任意 DOM 元素。
 */
export function useEventListener<E extends Event = Event>(
  target: MaybeElement | RefLike,
  event: string,
  handler: (e: E) => void,
  options?: AddEventListenerOptions,
): void {
  const savedHandler = useRef(handler);
  savedHandler.current = handler;

  useEffect(() => {
    const el = resolveTarget(target);
    if (!el) return;

    const listener = (e: Event) => savedHandler.current(e as E);
    el.addEventListener(event, listener, options);
    return () => el.removeEventListener(event, listener, options);
  }, [target, event, options]);
}
