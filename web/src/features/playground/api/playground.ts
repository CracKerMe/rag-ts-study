import type { PreviewChunk } from '@/features/sources/api/sources';
import type { RetrieveTrace, SearchMode, SourceChunk, SourceDoc } from '@/types/agent';

/**
 * Playground 走的是「公共库桶」（服务端的 COMMON_PROJECT_ID）专属的一组 legacy 路由：
 * 公共桶没有 projects 行、也没有 project_sources 挂载记录，/api/projects/:id/... 那套
 * 会被 requireProject 直接判 404，所以这里的路径都不带 projectId。
 */

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/** 公共库里的文档没有服务端持久化的启停状态，enabled 由前端本地维护 */
export type PlaygroundSource = Omit<SourceDoc, 'enabled'>;

/** 文件入库：Playground 是全局单知识库，不挂在具体项目下 */
export async function ingestFile(file: File): Promise<{ docId: string; chunks: number; skipped: boolean; duplicateOf?: string }> {
  const form = new FormData();
  form.append('file', file);
  const data = await readJson<{ docId?: string; chunks?: number; skipped?: boolean; duplicateOf?: string }>(
    await fetch('/ingest', { method: 'POST', body: form }),
  );
  return { docId: data.docId ?? '', chunks: data.chunks ?? 0, skipped: data.skipped ?? false, duplicateOf: data.duplicateOf };
}

export async function listSources(): Promise<PlaygroundSource[]> {
  const data = await readJson<{ sources?: PlaygroundSource[] }>(await fetch('/sources'));
  return data.sources ?? [];
}

export async function deleteSource(docId: string): Promise<void> {
  await readJson(await fetch(`/sources/${encodeURIComponent(docId)}`, { method: 'DELETE' }));
}

export async function fetchSourceChunks(docId: string): Promise<PreviewChunk[]> {
  const data = await readJson<{ chunks?: PreviewChunk[] }>(await fetch(`/sources/${encodeURIComponent(docId)}/chunks`));
  return data.chunks ?? [];
}

export type AskStreamEvent =
  | { type: 'delta'; content?: string }
  | { type: 'trace'; trace?: RetrieveTrace }
  | { type: 'sources'; sources?: SourceChunk[] }
  | { type: 'done' }
  | { type: 'error'; message?: string };

export interface AskOptions {
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** 限定检索范围；undefined 表示全库，[] 表示用户关掉了所有来源 */
  docIds?: string[];
  topK?: number;
  searchMode?: SearchMode;
  signal?: AbortSignal;
}

/** 流式问答：返回原始 Response，调用方自己拿 readSSELines 逐行解析 —— 这里不该替调用方决定怎么消费流 */
export async function askQuestion(question: string, options: AskOptions = {}): Promise<Response> {
  const { history = [], docIds, topK, searchMode, signal } = options;
  const res = await fetch('/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, history, docIds, topK, searchMode }),
    signal,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return res;
}
