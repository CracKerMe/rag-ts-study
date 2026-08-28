export interface CompletionSource {
  docId: string;
  filename: string;
  chunkIndex: number;
  /** 该分块的前 120 字，供引用锚点悬停预览用，不必再单独请求分块内容 */
  snippet: string;
}

export interface CompletionRequest {
  before: string;
  heading?: string;
  projectId?: string;
  /** 关掉时后端完全不检索，纯语言模型续写 */
  useKnowledge?: boolean;
}

export interface CompletionResult {
  text: string;
  sources: CompletionSource[];
}

/** 行内续写：请求方需要能中止在途请求，所以接收调用方传入的 signal */
export async function requestCompletion(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResult> {
  const res = await fetch('/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { text?: string; sources?: CompletionSource[] };
  return { text: (data.text ?? '').trim(), sources: data.sources ?? [] };
}

export type CompletionEventKind = 'shown' | 'accepted' | 'dismissed';

/** 埋点上报：曝光/采纳/放弃。失败静默——统计丢一条不影响编辑体验，绝不能因此打扰用户 */
export function reportCompletionEvent(projectId: string, event: CompletionEventKind, grounded: boolean): void {
  void fetch(`/api/projects/${encodeURIComponent(projectId)}/completion-events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event, grounded }),
  }).catch(() => {});
}

export interface CompletionStats {
  shown: number;
  accepted: number;
  dismissed: number;
  acceptanceRate: number;
}

export async function fetchCompletionStats(projectId: string): Promise<CompletionStats> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/stats/completions`);
  const data = (await res.json().catch(() => ({}))) as { stats?: CompletionStats };
  return data.stats ?? { shown: 0, accepted: 0, dismissed: 0, acceptanceRate: 0 };
}
