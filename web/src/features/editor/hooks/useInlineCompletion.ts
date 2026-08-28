import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { InlineCompletion, type CompletionPhase, type InlineCompletionSettings } from '@/features/editor/extensions/inline-completion';
import { reportCompletionEvent, type CompletionEventKind } from '@/features/editor/api/completion';

const PREF_KEY = 'agent-editor:autocomplete';
const PREF_KNOWLEDGE_KEY = 'agent-editor:autocomplete:knowledge';
const PREF_SPEED_KEY = 'agent-editor:autocomplete:speed';

export type CompletionSpeed = 'fast' | 'normal' | 'slow';

/** 触发延迟：设置面板里的「灵敏度」直接映射到停手后等待的毫秒数 */
const SPEED_DELAY_MS: Record<CompletionSpeed, number> = { fast: 600, normal: 1200, slow: 2200 };

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw !== '0';
  } catch {
    return fallback;
  }
}

function readSpeedPref(): CompletionSpeed {
  try {
    const raw = localStorage.getItem(PREF_SPEED_KEY);
    return raw === 'fast' || raw === 'normal' || raw === 'slow' ? raw : 'normal';
  } catch {
    return 'normal';
  }
}

function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 隐私模式下写不了 localStorage，不影响本次会话 */
  }
}

export interface InlineCompletionControl {
  enabled: boolean;
  phase: CompletionPhase;
  useKnowledge: boolean;
  speed: CompletionSpeed;
  setEnabled: (on: boolean) => void;
  setUseKnowledge: (on: boolean) => void;
  setSpeed: (speed: CompletionSpeed) => void;
  /** 文档/选区变化时重排触发计时 */
  schedule: () => void;
  /** 用户明确要打断时取消挂起的请求 */
  cancel: () => void;
  /** ⌥\：不等停手，立即触发一次 */
  trigger: () => void;
  /** ⌥]：丢弃当前这条续写，强制重新生成一条 */
  regenerate: () => void;
}

/**
 * 行内自动续写的实例生命周期与开关。
 *
 * `canTrigger` / `getSettings` 都走 ref 而不是直接闭包捕获 state：实例只在 editor 就绪时建一次，
 * 直接捕获会把首帧的值冻住——那样「弹窗打开时不要续写」「知识库开关刚被关掉」这类判断永远读到旧值。
 */
export function useInlineCompletion(
  editor: Editor | null,
  projectId: string,
  canTrigger: () => boolean,
): InlineCompletionControl {
  const [enabled, setEnabledState] = useState(true);
  const [useKnowledge, setUseKnowledgeState] = useState(true);
  const [speed, setSpeedState] = useState<CompletionSpeed>('normal');
  const [phase, setPhase] = useState<CompletionPhase>('idle');
  const instanceRef = useRef<InlineCompletion | null>(null);
  const canTriggerRef = useRef(canTrigger);
  canTriggerRef.current = canTrigger;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const settingsRef = useRef<InlineCompletionSettings>({ projectId, useKnowledge: true, delayMs: SPEED_DELAY_MS.normal });
  settingsRef.current = { projectId, useKnowledge, delayMs: SPEED_DELAY_MS[speed] };

  useEffect(() => {
    if (!editor) return;
    const instance = new InlineCompletion(editor, {
      canTrigger: () => canTriggerRef.current(),
      onPhase: setPhase,
      getSettings: () => settingsRef.current,
      onEvent: (event: CompletionEventKind, grounded: boolean) => {
        if (projectIdRef.current) reportCompletionEvent(projectIdRef.current, event, grounded);
      },
    });
    instanceRef.current = instance;

    const pref = readBoolPref(PREF_KEY, true);
    instance.setEnabled(pref);
    setEnabledState(pref);
    setUseKnowledgeState(readBoolPref(PREF_KNOWLEDGE_KEY, true));
    setSpeedState(readSpeedPref());

    return () => {
      instance.destroy();
      instanceRef.current = null;
    };
  }, [editor, projectId]);

  const setEnabled = useCallback((on: boolean): void => {
    instanceRef.current?.setEnabled(on);
    setEnabledState(on);
    writePref(PREF_KEY, on ? '1' : '0');
  }, []);

  const setUseKnowledge = useCallback((on: boolean): void => {
    setUseKnowledgeState(on);
    writePref(PREF_KNOWLEDGE_KEY, on ? '1' : '0');
  }, []);

  const setSpeed = useCallback((next: CompletionSpeed): void => {
    setSpeedState(next);
    writePref(PREF_SPEED_KEY, next);
  }, []);

  const schedule = useCallback((): void => instanceRef.current?.schedule(), []);
  const cancel = useCallback((): void => instanceRef.current?.cancel(), []);
  const trigger = useCallback((): void => instanceRef.current?.trigger(), []);
  const regenerate = useCallback((): void => instanceRef.current?.regenerate(), []);

  return { enabled, phase, useKnowledge, speed, setEnabled, setUseKnowledge, setSpeed, schedule, cancel, trigger, regenerate };
}
