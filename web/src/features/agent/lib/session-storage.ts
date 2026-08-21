const KEY_PREFIX = 'agent-editor:session-id:';

/**
 * 会话 id 的本地持久化。刷新页面后靠它接回上一次的对话——
 * 本地只存 id，消息正文落在服务端 sqlite 里。
 *
 * 按 projectId 分命名空间：切到别的项目不该接回上一个项目的对话。
 */
export function loadSessionId(projectId: string): string | null {
  try {
    return localStorage.getItem(KEY_PREFIX + projectId);
  } catch {
    return null;
  }
}

export function saveSessionId(projectId: string, sessionId: string): void {
  try {
    localStorage.setItem(KEY_PREFIX + projectId, sessionId);
  } catch {
    /* 隐私模式下写不了 localStorage，不影响本次会话 */
  }
}

/** 清空会话时一并清掉本地存的 id——否则刷新页面还会拿它去拉服务端历史，把已清空的对话接回来 */
export function clearSessionId(projectId: string): void {
  try {
    localStorage.removeItem(KEY_PREFIX + projectId);
  } catch {
    /* 同上，读写失败不影响当前状态 */
  }
}
