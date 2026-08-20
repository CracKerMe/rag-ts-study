export interface MemoryRow {
  id: number;
  kind: string;
  content: string;
  createdAt: number;
}

export async function fetchMemories(): Promise<MemoryRow[]> {
  try {
    const res = await fetch('/memories');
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
