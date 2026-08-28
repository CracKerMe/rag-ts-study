import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { LintController } from '@/features/editor/extensions/lint-controller';

const PREF_KEY = 'agent-editor:background-lint';

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw !== '0';
  } catch {
    return fallback;
  }
}

function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 隐私模式下写不了 localStorage，不影响本次会话 */
  }
}

export interface BackgroundLintControl {
  enabled: boolean;
  setEnabled: (on: boolean) => void;
  /** 文档变化后调用：清掉当前段落旧标注并重新计时 */
  schedule: (docChanged?: boolean) => void;
}

/**
 * 后台增量校对的开关与生命周期。默认关闭——这是一个会主动发起 LLM 请求的新功能，
 * 不该在用户没选择的情况下悄悄开始跑，与"续写默认开"的取舍刻意不同。
 */
export function useBackgroundLint(editor: Editor | null, projectId: string, canRun: () => boolean): BackgroundLintControl {
  const [enabled, setEnabledState] = useState(false);
  const instanceRef = useRef<LintController | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const canRunRef = useRef(canRun);
  canRunRef.current = canRun;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  useEffect(() => {
    if (!editor) return;
    const instance = new LintController(editor, {
      canRun: () => enabledRef.current && canRunRef.current(),
      getProjectId: () => projectIdRef.current,
    });
    instanceRef.current = instance;
    setEnabledState(readBoolPref(PREF_KEY, false));
    return () => {
      instance.destroy();
      instanceRef.current = null;
    };
  }, [editor]);

  const setEnabled = useCallback((on: boolean): void => {
    enabledRef.current = on;
    setEnabledState(on);
    writePref(PREF_KEY, on ? '1' : '0');
    if (on) instanceRef.current?.schedule(false);
    else editor?.commands.clearAllLint();
  }, [editor]);

  const schedule = useCallback((docChanged = true): void => instanceRef.current?.schedule(docChanged), []);

  return { enabled, setEnabled, schedule };
}
