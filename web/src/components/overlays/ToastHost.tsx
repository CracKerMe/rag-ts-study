import { toast as sonnerToast } from 'sonner';

import { Toaster } from '@/components/ui/sonner';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

/**
 * 全局轻提示，命令式 API（`toast(...)`），底层由 shadcn 的 sonner 组件渲染。
 *
 * 带 action 时不再是"只读通知"，而是一次可挽回的操作机会（例如「已跳过 3 处 · 撤销」）；
 * 有 action 的提示停留更久，避免用户还没看清就消失。
 */
export function toast(message: string, type?: 'ok' | 'err', action?: ToastAction): void {
  const fn = type === 'ok' ? sonnerToast.success : type === 'err' ? sonnerToast.error : sonnerToast;
  fn(message, {
    duration: action ? 6000 : 3200,
    action: action ? { label: action.label, onClick: action.onClick } : undefined,
  });
}

export function ToastHost() {
  return <Toaster position="bottom-center" richColors closeButton={false} />;
}
