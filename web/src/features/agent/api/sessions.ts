import type { SessionSummary } from '@/types/agent';

/** 服务端 sqlite 里存下来的一条历史消息 */
export interface StoredMessage {
  role: 'user' | 'assistant';
  content: string;
  turnId: string | null;
  sources?: import('@/types/agent').SourceChunk[];
}

/**
 * 拉取某个会话的历史消息，用于刷新页面后接回上一次对话。
 * 拉不到就当作新会话——恢复失败不该挡着用户开始新的一轮。
 */
export async function fetchSessionMessages(
  projectId: string,
  sessionId: string,
): Promise<StoredMessage[]> {
  try {
    const res = await fetch(
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}`,
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { messages?: StoredMessage[] };
    return data.messages ?? [];
  } catch {
    return [];
  }
}

/**
 * 清空会话：把服务端 sqlite 里这个 session 的消息/提案一并删掉，
 * 否则刷新页面后 `restore` 还会把它们重新拉回来。删不掉也不阻塞前端清空。
 */
export async function deleteSession(projectId: string, sessionId: string): Promise<void> {
  try {
    await fetch(`/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  } catch {
    /* 网络失败就算了——本地状态已经清空，用户能看到的结果是对的 */
  }
}

/** 这个项目下的历史会话，按最近更新排序（服务端已按首条消息自动起好标题） */
export async function fetchSessions(projectId: string): Promise<SessionSummary[]> {
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sessions`);
    if (!res.ok) return [];
    const data = (await res.json()) as { sessions?: SessionSummary[] };
    return data.sessions ?? [];
  } catch {
    return [];
  }
}
