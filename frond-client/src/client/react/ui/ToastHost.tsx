import { useEffect, useState } from 'react';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastState {
  id: number;
  message: string;
  type?: 'ok' | 'err';
  action?: ToastAction;
  show: boolean;
}

type Listener = (state: ToastState | null) => void;
let listener: Listener | null = null;
let seq = 0;
let dismissTimer: ReturnType<typeof setTimeout> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * 全局轻提示，命令式 API（`toast(...)`）。
 *
 * 带 action 时不再是"只读通知"，而是一次可挽回的操作机会（例如「已跳过 3 处 · 撤销」）；
 * 有 action 的提示停留更久，避免用户还没看清就消失。
 */
export function toast(message: string, type?: 'ok' | 'err', action?: ToastAction): void {
  clearTimeout(dismissTimer);
  clearTimeout(hideTimer);
  const id = ++seq;
  listener?.({ id, message, type, action, show: false });
  // 先渲染在起始位置，下一帧再置 show，否则 transition 不会触发
  requestAnimationFrame(() => listener?.({ id, message, type, action, show: true }));
  dismissTimer = setTimeout(dismissToast, action ? 6000 : 3200);
}

/** 收起当前提示 */
export function dismissToast(): void {
  clearTimeout(dismissTimer);
  clearTimeout(hideTimer);
  listener?.(null);
}

export function ToastHost() {
  const [state, setState] = useState<ToastState | null>(null);

  useEffect(() => {
    listener = setState;
    return () => {
      listener = null;
    };
  }, []);

  if (!state) return null;

  const tone = state.type === 'ok' ? 'bg-ed-success' : state.type === 'err' ? 'bg-ed-danger' : 'bg-[#1e2230]';

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={`fixed bottom-6 left-1/2 z-[300] flex max-w-[70vw] items-center gap-3 rounded-[10px] py-2.5 pr-3.5 pl-4.5 text-[13px] font-semibold text-white shadow-ed-lg transition-[opacity,transform] duration-200 ${tone} ${
        state.show ? 'translate-x-[-50%] translate-y-0 opacity-100' : 'translate-x-[-50%] translate-y-2.5 opacity-0'
      }`}
    >
      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{state.message}</span>
      {state.action && (
        <button
          type="button"
          className="flex-none rounded-[7px] bg-white/20 px-2.5 py-1 text-xs font-bold text-white transition-colors hover:bg-white/35"
          onClick={() => {
            dismissToast();
            state.action?.onClick();
          }}
        >
          {state.action.label}
        </button>
      )}
    </div>
  );
}
