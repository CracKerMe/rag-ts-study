const KEY_PREFIX = 'agent-editor:preset-id:';

/** 记住每个项目当前选中的 Agent 预设，对齐 session-storage.ts 的命名空间/容错模式 */
export function loadPresetId(projectId: string): string | null {
  try {
    return localStorage.getItem(KEY_PREFIX + projectId);
  } catch {
    return null;
  }
}

export function savePresetId(projectId: string, presetId: string): void {
  try {
    localStorage.setItem(KEY_PREFIX + projectId, presetId);
  } catch {
    /* 隐私模式下写不了 localStorage，不影响本次会话 */
  }
}
