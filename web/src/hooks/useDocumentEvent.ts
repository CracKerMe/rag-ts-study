import { useEffect } from "react";

/**
 * 在 document 上监听事件，组件卸载时自动清理。
 * 适用于模态框 Esc 关闭、全局快捷键等场景。
 */
export function useDocumentEvent<E extends Event = Event>(
 event: string,
 handler: (e: E) => void,
 options?: AddEventListenerOptions,
): void {
 useEffect(() => {
  const listener = (e: Event) => handler(e as E);
  document.addEventListener(event, listener, options);
  return () => document.removeEventListener(event, listener, options);
 }, [event, handler, options]);
}
