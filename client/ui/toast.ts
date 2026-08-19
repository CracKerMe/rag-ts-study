import { $, el, esc } from '../lib/dom.js';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

let timer: ReturnType<typeof setTimeout> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * 全局轻提示。
 *
 * 带 action 时不再是"只读通知"，而是一次可挽回的操作机会（例如「已跳过 3 处 · 撤销」）；
 * 有 action 的提示停留更久，避免用户还没看清就消失。
 */
export function toast(message: string, type?: 'ok' | 'err', action?: ToastAction): void {
  const node = $('#toast');
  clearTimeout(timer);
  clearTimeout(hideTimer);

  node.className = `toast ${type ?? ''}`;
  node.innerHTML = `<span class="toast-msg">${esc(message)}</span>`;
  if (action) {
    const btn = el('button', 'toast-action');
    btn.type = 'button';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      dismissToast();
      action.onClick();
    });
    node.append(btn);
  }

  node.hidden = false;
  // 先渲染在起始位置，下一帧再加 .show，否则 transition 不会触发
  requestAnimationFrame(() => node.classList.add('show'));

  timer = setTimeout(dismissToast, action ? 6000 : 3200);
}

/** 收起当前提示（先播完淡出，再真正 hidden） */
export function dismissToast(): void {
  const node = $('#toast');
  clearTimeout(timer);
  clearTimeout(hideTimer);
  if (node.hidden) return;
  node.classList.remove('show');
  hideTimer = setTimeout(() => {
    node.hidden = true;
    node.innerHTML = '';
  }, 200);
}
