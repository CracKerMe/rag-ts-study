const KEY_PREFIX = 'agent-editor:view-state:';

export interface EditorViewState {
  /** 正文滚动容器的 scrollTop */
  scrollTop: number;
  /** 光标位置（ProseMirror 文档坐标） */
  cursor: number;
}

/**
 * 每个项目记住「上次看到哪儿、光标停在哪儿」。
 *
 * 长文档每次刷新都从头开始、光标也没了，是这个编辑器和 Word / Docs 差距最烦人的一处：
 * 用户得自己滚回去找刚才写到哪。存 sessionStorage 而不是 localStorage —— 这是
 * 「这次浏览会话」的临时位置，不该跨天带回来。
 */
export function loadViewState(projectId: string): EditorViewState | null {
  try {
    const raw = sessionStorage.getItem(KEY_PREFIX + projectId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EditorViewState>;
    if (typeof parsed?.scrollTop !== 'number' || typeof parsed?.cursor !== 'number') return null;
    return { scrollTop: parsed.scrollTop, cursor: parsed.cursor };
  } catch {
    return null;
  }
}

export function saveViewState(projectId: string, state: EditorViewState): void {
  try {
    sessionStorage.setItem(KEY_PREFIX + projectId, JSON.stringify(state));
  } catch {
    /* 隐私模式下写不了 sessionStorage，不影响本次会话 */
  }
}
