import type { PreviewChunk, PreviewChunkPage } from '@/features/sources/api/sources';
import type { RecallMode, RetrieveTrace, SearchMode, SourceChunk, SourceDoc, Trajectory, TrajectoryEvent, TrajectoryHeader } from '@/types/agent';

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

export async function fetchSourceChunks(docId: string, page = 1, pageSize = 50): Promise<PreviewChunkPage> {
  const url = new URL(`/sources/${encodeURIComponent(docId)}/chunks`, window.location.origin);
  url.searchParams.set('page', String(page));
  url.searchParams.set('pageSize', String(pageSize));
  const data = await readJson<{
    docId?: string;
    filename?: string;
    chunks?: PreviewChunk[];
    page?: number;
    pageSize?: number;
    total?: number;
    totalPages?: number;
    hasMore?: boolean;
  }>(await fetch(url.toString()));
  const total = Number(data.total ?? data.chunks?.length ?? 0) || 0;
  const resolvedPageSize = Number(data.pageSize ?? pageSize) || pageSize;
  return {
    docId: data.docId ?? docId,
    filename: data.filename ?? '',
    chunks: data.chunks ?? [],
    page: Number(data.page ?? page) || page,
    pageSize: resolvedPageSize,
    total,
    totalPages: Number(data.totalPages ?? Math.max(1, Math.ceil(total / Math.max(resolvedPageSize, 1)))) || 1,
    hasMore: data.hasMore ?? false,
  };
}

export type AskStreamEvent =
  | { type: 'delta'; content?: string }
  | { type: 'trace'; trace?: RetrieveTrace }
  | { type: 'sources'; sources?: SourceChunk[] }
  /** 轨迹会话头：本轮归属的会话、轮次 id 与血缘，随后才是逐条事件 */
  | { type: 'trajectory_header'; header?: TrajectoryHeader; turnId?: string }
  | { type: 'trajectory'; event?: TrajectoryEvent }
  | { type: 'done' }
  | { type: 'error'; message?: string };

export interface AskOptions {
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** 轨迹会话 id：让同一浏览器里的多轮追加进同一个 JSONL，缺省时由服务端新建并回传 */
  sessionId?: string;
  /** 重新生成时传被重跑那轮的 turnId，落进轨迹血缘（lineage.reason = 'regenerate'） */
  parentTurnId?: string | null;
  /** 限定检索范围；undefined 表示全库，[] 表示用户关掉了所有来源 */
  docIds?: string[];
  topK?: number;
  searchMode?: SearchMode;
  recallMode?: RecallMode;
  signal?: AbortSignal;
}

/** 流式问答：返回原始 Response，调用方自己拿 readSSELines 逐行解析 —— 这里不该替调用方决定怎么消费流 */
export async function askQuestion(question: string, options: AskOptions = {}): Promise<Response> {
  const { history = [], docIds, topK, searchMode, recallMode, sessionId, parentTurnId, signal } = options;
  const res = await fetch('/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, history, docIds, topK, searchMode, recallMode, sessionId, parentTurnId }),
    signal,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return res;
}

/** 读回一条完整轨迹（含服务端落盘的历史轮次），比浏览器里留的那份更全 */
export async function fetchTrajectory(sessionId: string): Promise<Trajectory> {
  return readJson<Trajectory>(await fetch(`/trajectories/${encodeURIComponent(sessionId)}`));
}

/** JSONL 下载地址：直接指向服务端落盘文件，不在前端二次拼装，避免与真正的日志出现偏差 */
export function trajectoryDownloadUrl(sessionId: string): string {
  return `/trajectories/${encodeURIComponent(sessionId)}?format=jsonl`;
}

/**
 * 下载落盘的 JSONL。
 *
 * 不用裸 `<a download>`：那条路径上任何一层把请求接走（开发代理漏配前缀、生产网关
 * 回落 SPA index.html、会话被清理后的 404 页），浏览器都会一声不吭地把 HTML 存成
 * `.jsonl`，用户拿到手才发现不是日志。这里先取回来验一遍内容类型，再用 blob 触发保存，
 * 拿错东西时抛错让面板显式报出来。
 */
export async function downloadTrajectoryJsonl(sessionId: string): Promise<void> {
  const res = await fetch(trajectoryDownloadUrl(sessionId));
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('text/html')) throw new Error('拿到的是网页而不是日志，检查 /trajectories 是否被代理到服务端');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${sessionId}.jsonl`;
  link.click();
  URL.revokeObjectURL(url);
}
