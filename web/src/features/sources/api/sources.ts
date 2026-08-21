import type { SourceDoc, SourceHit } from '@/types/agent';

export interface IngestResult {
  source: string;
  chunks: number;
}

export interface PreviewChunk {
  chunkIndex: number;
  heading: string;
  text: string;
}

export async function fetchSources(projectId: string): Promise<SourceDoc[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sources`);
  const data = (await res.json().catch(() => ({}))) as { error?: string; sources?: SourceDoc[] };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.sources ?? [];
}

/** 上传文件入库到知识库（不改动正文，区别于 features/editor/api 里「导入文档替换正文」的 upload） */
export async function ingestSource(projectId: string, file: File): Promise<IngestResult> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/ingest`, { method: 'POST', body: form });
  const data = (await res.json().catch(() => ({}))) as { error?: string; source?: string; chunks?: number };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return { source: data.source ?? file.name, chunks: data.chunks ?? 0 };
}

export async function deleteSource(projectId: string, source: string): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sources/${encodeURIComponent(source)}`, { method: 'DELETE' });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
}

export async function searchSources(projectId: string, query: string): Promise<SourceHit[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sources/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; results?: SourceHit[] };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.results ?? [];
}

export async function fetchSourceChunks(projectId: string, source: string): Promise<PreviewChunk[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sources/${encodeURIComponent(source)}/chunks`);
  const data = (await res.json().catch(() => ({}))) as { error?: string; chunks?: PreviewChunk[] };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.chunks ?? [];
}
