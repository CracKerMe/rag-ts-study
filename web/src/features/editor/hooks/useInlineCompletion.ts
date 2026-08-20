import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { InlineCompletion, type CompletionPhase } from '@/features/editor/extensions/inline-completion';

const PREF_KEY = 'agent-editor:autocomplete';

function readPref(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

export interface InlineCompletionControl {
  enabled: boolean;
  phase: CompletionPhase;
  setEnabled: (on: boolean) => void;
  /** 文档/选区变化时重排触发计时 */
  schedule: () => void;
  /** 用户明确要打断时取消挂起的请求 */
  cancel: () => void;
}

/**
 * 行内自动续写的实例生命周期与开关。
 *
 * `canTrigger` 走 ref 而不是直接闭包捕获 state：实例只在 editor 就绪时建一次，
 * 直接捕获会把首帧的值冻住——那样「弹窗打开时不要续写」这类判断永远读到旧值。
 */
export function useInlineCompletion(
  editor: Editor | null,
  canTrigger: () => boolean,
): InlineCompletionControl {
  const [enabled, setEnabledState] = useState(true);
  const [phase, setPhase] = useState<CompletionPhase>('idle');
  const instanceRef = useRef<InlineCompletion | null>(null);
  const canTriggerRef = useRef(canTrigger);
  canTriggerRef.current = canTrigger;

  useEffect(() => {
    if (!editor) return;
    const instance = new InlineCompletion(editor, {
      canTrigger: () => canTriggerRef.current(),
      onPhase: setPhase,
    });
    instanceRef.current = instance;

    const pref = readPref();
    instance.setEnabled(pref);
    setEnabledState(pref);

    return () => {
      instance.destroy();
      instanceRef.current = null;
    };
  }, [editor]);

  const setEnabled = useCallback((on: boolean): void => {
    instanceRef.current?.setEnabled(on);
    setEnabledState(on);
    try {
      localStorage.setItem(PREF_KEY, on ? '1' : '0');
    } catch {
      /* 隐私模式下写不了 localStorage，不影响本次会话 */
    }
  }, []);

  const schedule = useCallback((): void => instanceRef.current?.schedule(), []);
  const cancel = useCallback((): void => instanceRef.current?.cancel(), []);

  return { enabled, phase, setEnabled, schedule, cancel };
}
