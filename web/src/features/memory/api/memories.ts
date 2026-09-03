export interface MemoryRow {
  id: number;
  kind: string;
  content: string;
  /** 记忆所属项目；null 表示全局（项目隔离上线之前写下的老数据） */
  projectId?: string | null;
  createdAt: number;
}

/**
 * 取这个项目会用到的记忆。
 *
 * 传 projectId 时服务端只返回「属于这个项目的」加上「没有归属的老数据」——
 * 与 Agent 真正注入提示词的那一份完全一致。面板要是显示了别的项目的条目，
 * 用户就会去删一条其实不影响当前项目的记忆。
 */
export async function fetchMemories(projectId?: string): Promise<MemoryRow[]> {
  try {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    const res = await fetch(`/memories${qs}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { memories?: MemoryRow[] };
    return data.memories ?? [];
  } catch {
    return [];
  }
}

/** 静默失败：删除已经在本地列表里生效了，通知失败不该打断用户 */
export async function deleteMemory(id: number): Promise<void> {
  await fetch(`/memories/${id}`, { method: 'DELETE' }).catch(() => {});
}
