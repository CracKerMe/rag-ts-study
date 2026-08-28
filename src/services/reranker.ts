import { config } from '../config.js';
import { fetchWithRetry, postJson } from '../http.js';
import type { RetrievedChunk } from '../types.js';

export interface Reranker {
  enabled: boolean;
  /** 对候选分块按与 query 的相关性重新排序并截到 topK；未配置 rerank 服务时原样透传 */
  rerank(query: string, chunks: RetrievedChunk[], topK: number, signal?: AbortSignal): Promise<RetrievedChunk[]>;
}

/**
 * 通用 rerank 端点（Cohere Rerank / Xinference / Jina 等广泛采用的约定）：
 * POST {baseUrl}/rerank { model, query, documents, top_n } -> { results: [{ index, relevance_score }] }
 */
export function createReranker(): Reranker {
  const { baseUrl, apiKey, model, enabled } = config.rerank;

  if (!enabled) {
    return { enabled: false, rerank: async (_query, chunks, topK) => chunks.slice(0, topK) };
  }

  const url = `${baseUrl.replace(/\/+$/, '')}/rerank`;
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};

  async function rerank(query: string, chunks: RetrievedChunk[], topK: number, signal?: AbortSignal): Promise<RetrievedChunk[]> {
    if (chunks.length === 0) return chunks;

    const body = { model, query, documents: chunks.map((c) => c.text), top_n: Math.min(topK, chunks.length) };
    const res = await fetchWithRetry(() =>
      postJson(url, headers, body, `Rerank（${chunks.length} 条候选）`, { timeoutMs: config.retrieval.timeoutMs, signal }),
    );
    const json = (await res.json()) as { results?: Array<{ index?: number; relevance_score?: number }> };
    const results = json?.results;
    if (!Array.isArray(results) || results.length === 0) {
      throw new Error(`[reranker] 响应缺少 results 数组: ${JSON.stringify(json).slice(0, 500)}`);
    }

    return results
      .filter((r): r is { index: number; relevance_score?: number } => typeof r.index === 'number' && chunks[r.index] !== undefined)
      .map((r) => ({ ...chunks[r.index], score: r.relevance_score ?? 0, distance: undefined }))
      .slice(0, topK);
  }

  return { enabled, rerank };
}

export const reranker = createReranker();
