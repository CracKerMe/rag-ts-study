export interface UploadedDocument {
  html: string;
  source: string;
  format: string;
  chunks: number;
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
