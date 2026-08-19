import { useEffect, useRef, useState } from 'react';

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
  resolve: (result: string | null) => void;
}

type Listener = (spec: ModalSpec | null) => void;
let listener: Listener | null = null;
let openState = false;

function openModal(spec: Omit<ModalSpec, 'resolve'>): Promise<string | null> {
  return new Promise((resolve) => {
    openState = true;
    listener?.({ ...spec, resolve });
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
  return openState;
}

/**
 * 应用内模态框，替代原生 confirm() / prompt()。
 *
 * 原生对话框不只是"样式不统一"：它会冻结整个页面（流式输出、Agent 轨迹全停），
 * 不能说明这次操作影响多大范围，关闭后也不把焦点还给原来的位置。
 */
export function ConfirmHost() {
  const [spec, setSpec] = useState<ModalSpec | null>(null);
  const [inputValue, setInputValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    listener = setSpec;
    return () => {
      listener = null;
    };
  }, []);

  useEffect(() => {
    if (!spec) return;
    setInputValue(spec.withInput ? (spec.value ?? '') : '');
    returnFocus.current = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => {
      if (spec.withInput) {
        inputRef.current?.focus();
        inputRef.current?.select();
      } else {
        okRef.current?.focus();
      }
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec === null]);

  if (!spec) return null;

  const settle = (result: string | null): void => {
    openState = false;
    spec.resolve(result);
    setSpec(null);
    returnFocus.current?.focus?.();
  };

  const confirmValue = (): string | null => {
    if (!spec.withInput) return '';
    const v = inputValue.trim();
    if (!v && !spec.allowEmpty) return null;
    return v;
  };

  const onOk = (): void => {
    const v = confirmValue();
    if (v === null) {
      inputRef.current?.focus();
      return;
    }
    settle(v);
  };

  const focusables = spec.withInput
    ? [inputRef.current, cancelRef.current, okRef.current]
    : [okRef.current, cancelRef.current];

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      settle(null);
      return;
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      onOk();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const list = focusables.filter((x): x is HTMLInputElement | HTMLButtonElement => x != null);
      const i = list.indexOf(document.activeElement as HTMLInputElement | HTMLButtonElement);
      const next = (i + (e.shiftKey ? -1 : 1) + list.length) % list.length;
      list[next]?.focus();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[500] flex items-center justify-center bg-[rgba(20,24,40,0.38)] p-5 backdrop-blur-[3px] animate-[fade_0.16s_ease_both]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) settle(null);
      }}
      onKeyDown={onKeyDown}
    >
      <div className="w-[min(400px,100%)] animate-[pop_0.2s_cubic-bezier(0.2,0.8,0.3,1)_both] rounded-2xl border border-ed-border bg-ed-panel p-5 shadow-ed-lg">
        <h2 className="mb-2 text-[15px] font-bold text-ed-text">{spec.title}</h2>
        {spec.body && (
          <div
            className="text-[13px] leading-[1.7] text-ed-text-secondary [&_b]:font-semibold [&_b]:text-ed-text"
            dangerouslySetInnerHTML={{ __html: spec.body }}
          />
        )}
        {spec.withInput && (
          <input
            ref={inputRef}
            className="mt-3 w-full rounded-[9px] border border-ed-border-strong px-3 py-2.5 text-[13px] text-ed-text outline-none transition-[border-color,box-shadow] focus:border-ed-primary focus:shadow-[0_0_0_3px_rgba(91,91,214,0.12)]"
            autoComplete="off"
            spellCheck={false}
            value={inputValue}
            placeholder={spec.placeholder}
            onChange={(e) => setInputValue(e.target.value)}
          />
        )}
        <div className="mt-[18px] flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            className="rounded-[9px] border border-ed-border bg-ed-panel px-4 py-1.5 text-xs font-semibold text-ed-text transition-colors hover:bg-ed-panel-sunk"
            onClick={() => settle(null)}
          >
            {spec.cancelLabel ?? '取消'}
          </button>
          <button
            ref={okRef}
            type="button"
            className={`rounded-[9px] px-4 py-1.5 text-xs font-semibold text-white transition-colors ${
              spec.danger ? 'bg-ed-danger hover:bg-[#cf3c41]' : 'bg-ed-primary hover:bg-ed-primary-hover'
            }`}
            onClick={onOk}
          >
            {spec.okLabel ?? '确定'}
          </button>
        </div>
      </div>
    </div>
  );
}
