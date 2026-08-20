import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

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
    if (spec.withInput) {
      const t = setTimeout(() => inputRef.current?.select(), 0);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec === null]);

  const settle = (result: string | null): void => {
    openState = false;
    spec?.resolve(result);
    setSpec(null);
    returnFocus.current?.focus?.();
  };

  const confirmValue = (): string | null => {
    if (!spec?.withInput) return '';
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

  return (
    <Dialog open={spec != null} onOpenChange={(open) => !open && settle(null)}>
      <DialogContent
        showCloseButton={false}
        className="w-[min(400px,100%)]"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onOk();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{spec?.title}</DialogTitle>
          {spec?.body && (
            <DialogDescription asChild>
              <div
                className="[&_b]:font-semibold [&_b]:text-foreground"
                dangerouslySetInnerHTML={{ __html: spec.body }}
              />
            </DialogDescription>
          )}
        </DialogHeader>
        {spec?.withInput && (
          <Input
            ref={inputRef}
            autoComplete="off"
            spellCheck={false}
            value={inputValue}
            placeholder={spec.placeholder}
            onChange={(e) => setInputValue(e.target.value)}
            autoFocus
          />
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => settle(null)}>
            {spec?.cancelLabel ?? '取消'}
          </Button>
          <Button variant={spec?.danger ? 'destructive' : 'default'} onClick={onOk}>
            {spec?.okLabel ?? '确定'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
