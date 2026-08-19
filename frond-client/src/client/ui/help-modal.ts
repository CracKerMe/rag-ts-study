import { $ } from '../lib/dom.js';

/**
 * 顶栏「?」触发的操作说明弹窗：纯展示、无输入，开合即状态，不需要 confirm.ts 那套 Promise 语义。
 */
export function initHelpModal(): void {
  const root = $('#help-modal');
  const trigger = $('#help-btn') as HTMLButtonElement;
  const closeBtn = $('#help-modal-close') as HTMLButtonElement;

  const close = (): void => {
    root.hidden = true;
    trigger.focus();
  };
  const open = (): void => {
    root.hidden = false;
    closeBtn.focus();
  };

  trigger.addEventListener('click', open);
  closeBtn.addEventListener('click', close);
  root.addEventListener('mousedown', (e) => {
    if (e.target === root) close();
  });
  // 捕获阶段拦截 Esc，避免冒泡到全局快捷键处理（比如中断正在跑的 Agent）
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && !root.hidden) {
        e.stopPropagation();
        close();
      }
    },
    true,
  );
}

/** 弹窗是否正在展示（全局快捷键需要据此让路） */
export function helpModalOpen(): boolean {
  return !$('#help-modal').hidden;
}
