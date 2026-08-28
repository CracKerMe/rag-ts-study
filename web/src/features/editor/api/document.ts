export interface UploadedDocument {
  html: string;
  source: string;
  format: string;
  chunks: number;
}

export interface SavedDocument {
  html: string;
  source: string | null;
  format: string | null;
  chunks: number;
}

/** 编辑器挂载时加载该项目上次保存的正文（若从未保存过则为 null） */
export async function fetchDocument(projectId: string): Promise<SavedDocument | null> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/document`);
  const data = (await res.json().catch(() => ({}))) as { error?: string; document?: SavedDocument | null };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.document ?? null;
}

/** 编辑器自动保存正文（防抖调用）；不传 source/format/chunks 时沿用上次保存的值 */
export async function saveDocument(
  projectId: string,
  patch: { html: string; source?: string; format?: string; chunks?: number },
): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/document`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
}

/** 将用户已经确认的当前正文重新分块并更新知识库索引。 */
export async function reindexDocument(projectId: string, text: string): Promise<number> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/document/reindex`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; chunks?: number };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.chunks ?? 0;
}

/** 导入文档：解析、入库并替换正文，区别于 features/sources/api 里「只入库不改正文」的 ingestSource */
export async function uploadDocument(projectId: string, file: File): Promise<UploadedDocument> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/upload`, { method: 'POST', body: form });
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    html?: string;
    source?: string;
    format?: string;
    chunks?: number;
  };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return {
    html: data.html || '<p></p>',
    source: data.source ?? file.name,
    format: data.format ?? '—',
    chunks: data.chunks ?? 0,
  };
}
