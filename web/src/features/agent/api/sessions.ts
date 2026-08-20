/** 服务端 sqlite 里存下来的一条历史消息 */
export interface StoredMessage {
  role: 'user' | 'assistant';
  content: string;
  turnId: string | null;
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
