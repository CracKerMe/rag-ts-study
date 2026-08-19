import { $ } from '../lib/dom.js';

export interface ConfirmOptions {
  title: string;
  /** 允许少量 <b> 强调，调用方负责内容安全 */
  body?: string;
  okLabel?: string;
  cancelLabel?: string;
  /** 破坏性操作用红色主按钮 */
  danger?: boolean;
}

export interface PromptOptions extends ConfirmOptions {
  value?: string;
  placeholder?: string;
  /** 允许提交空串（用于「留空即移除链接」这类语义） */
  allowEmpty?: boolean;
}

interface ModalSpec extends PromptOptions {
  withInput: boolean;
}

/**
 * 应用内模态框，替代原生 confirm() / prompt()。
 *
 * 原生对话框不只是"样式不统一"：它会冻结整个页面（流式输出、Agent 轨迹全停），
 * 不能说明这次操作影响多大范围，关闭后也不把焦点还给原来的位置。
 */
function openModal(spec: ModalSpec): Promise<string | null> {
  const root = $('#confirm');
  const okBtn = $('#confirm-ok') as HTMLButtonElement;
  const cancelBtn = $('#confirm-cancel') as HTMLButtonElement;
  const input = $('#confirm-input') as HTMLInputElement;
  const body = $('#confirm-body');
  const returnFocus = document.activeElement as HTMLElement | null;

  $('#confirm-title').textContent = spec.title;
  body.innerHTML = spec.body ?? '';
  body.hidden = !spec.body;
  okBtn.textContent = spec.okLabel ?? '确定';
  cancelBtn.textContent = spec.cancelLabel ?? '取消';
  okBtn.className = `btn ${spec.danger ? 'danger' : 'primary'}`;
  input.hidden = !spec.withInput;
  input.value = spec.withInput ? (spec.value ?? '') : '';
  input.placeholder = spec.placeholder ?? '';
  root.hidden = false;

  if (spec.withInput) {
    input.focus();
    input.select();
  } else {
    okBtn.focus();
  }

  return new Promise<string | null>((resolve) => {
    const focusables: HTMLElement[] = spec.withInput ? [input, cancelBtn, okBtn] : [okBtn, cancelBtn];

    const settle = (result: string | null): void => {
      root.hidden = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      root.removeEventListener('mousedown', onBackdrop);
      document.removeEventListener('keydown', onKey, true);
      returnFocus?.focus?.();
      resolve(result);
    };
    const confirmValue = (): string | null => {
      if (!spec.withInput) return '';
      const v = input.value.trim();
      if (!v && !spec.allowEmpty) return null;
      return v;
    };
    const onOk = (): void => {
      const v = confirmValue();
      if (v === null) {
        input.focus();
        return;
      }
      settle(v);
    };
    const onCancel = (): void => settle(null);
    const onBackdrop = (e: MouseEvent): void => {
      if (e.target === root) settle(null);
    };
    // 捕获阶段拦截：Esc / Enter 不能冒泡出去中断 Agent 或触发编辑器命令
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        settle(null);
        return;
      }
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        onOk();
        return;
      }
      if (e.key === 'Tab') {
        // 焦点锁在弹窗里循环，不让 Tab 跑到底下的编辑器上
        e.preventDefault();
        const i = focusables.indexOf(document.activeElement as HTMLElement);
        const next = (i + (e.shiftKey ? -1 : 1) + focusables.length) % focusables.length;
        focusables[next].focus();
      }
    };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    root.addEventListener('mousedown', onBackdrop);
    document.addEventListener('keydown', onKey, true);
  });
}

/** 是 / 否确认；resolve(false) 表示取消 */
export async function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return (await openModal({ ...opts, withInput: false })) !== null;
}

/** 单行输入；resolve(null) 表示取消 */
export function promptDialog(opts: PromptOptions): Promise<string | null> {
  return openModal({ ...opts, withInput: true });
}

/** 模态框是否正在展示（全局快捷键需要据此让路） */
export function confirmOpen(): boolean {
  return !$('#confirm').hidden;
}
