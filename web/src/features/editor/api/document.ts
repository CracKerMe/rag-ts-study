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
  /** 服务端记下的落盘时间，状态栏的「已保存 hh:mm」用的就是它 */
  updatedAt: number;
}

export interface SaveDocumentPatch {
  html: string;
  source?: string;
  format?: string;
  chunks?: number;
  /**
   * 客户端手上这份正文的 updatedAt。服务端发现自己更新了就返回 409，
   * 而不是默默覆盖掉别人（另一个标签页 / 后台作业）刚写进去的内容。
   */
  baseUpdatedAt?: number;
}

/** 服务端上的正文比客户端手上的新；带着服务端那一份，交给调用方让用户选怎么处理 */
export class DocumentConflictError extends Error {
  constructor(readonly remote: SavedDocument) {
    super('文档已在别处被修改');
    this.name = 'DocumentConflictError';
  }
}

/** 编辑器挂载时加载该项目上次保存的正文（若从未保存过则为 null） */
export async function fetchDocument(projectId: string): Promise<SavedDocument | null> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/document`);
  const data = (await res.json().catch(() => ({}))) as { error?: string; document?: SavedDocument | null };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.document ?? null;
}

/**
 * 编辑器自动保存正文（防抖调用）；不传 source/format/chunks 时沿用上次保存的值。
 *
 * keepalive：页面正在关闭/隐藏时发的那一次兜底保存要带上它，
 * 否则请求会随文档一起被浏览器取消，最后一段输入就没了。
 */
export async function saveDocument(
  projectId: string,
  patch: SaveDocumentPatch,
  options: { keepalive?: boolean } = {},
): Promise<SavedDocument> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/document`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
    keepalive: options.keepalive,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; document?: SavedDocument };
  if (res.status === 409 && data.document) throw new DocumentConflictError(data.document);
  if (!res.ok || !data.document) throw new Error(data.error || `HTTP ${res.status}`);
  return data.document;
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

export interface DocumentSnapshotSummary {
  id: number;
  source: string | null;
  format: string | null;
  chunks: number;
  label: string | null;
  createdAt: number;
}

/** 版本历史：列出该项目的自动/手动快照（不含正文，正文按需单独取） */
export async function fetchSnapshots(projectId: string): Promise<DocumentSnapshotSummary[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/document/snapshots`);
  const data = (await res.json().catch(() => ({}))) as { error?: string; snapshots?: DocumentSnapshotSummary[] };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.snapshots ?? [];
}

/** 手动保存一个命名版本（不受自动快照的数量上限约束） */
export async function createSnapshot(projectId: string, label?: string): Promise<DocumentSnapshotSummary> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/document/snapshots`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; snapshot?: DocumentSnapshotSummary };
  if (!res.ok || !data.snapshot) throw new Error(data.error || `HTTP ${res.status}`);
  return data.snapshot;
}

/** 回退到某个版本：服务端会先把「回退前」的当下状态另存一份，再把正文替换回目标版本 */
export async function restoreSnapshot(projectId: string, id: number): Promise<SavedDocument> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/document/snapshots/${id}/restore`, { method: 'POST' });
  const data = (await res.json().catch(() => ({}))) as { error?: string; document?: SavedDocument };
  if (!res.ok || !data.document) throw new Error(data.error || `HTTP ${res.status}`);
  return data.document;
}

export async function deleteSnapshot(projectId: string, id: number): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/document/snapshots/${id}`, { method: 'DELETE' });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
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
