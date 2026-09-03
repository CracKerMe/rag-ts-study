export interface CitationRef {
  docId: string;
  sourceProjectId?: string;
  version?: number;
}

/**
 * 问服务端：这些引用依据里，哪些来源已经不是当初那一版了。
 *
 * 失败静默返回空——过期标记是锦上添花的提示，网络抖一下就把满屏正文标成"依据已过期"
 * 比不标更糟，宁可这一轮什么都不显示，等下一次检查。
 */
export async function checkStaleCitations(projectId: string, refs: CitationRef[]): Promise<string[]> {
  if (refs.length === 0) return [];
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/citations/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refs }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { stale?: string[] };
    return data.stale ?? [];
  } catch {
    return [];
  }
}
