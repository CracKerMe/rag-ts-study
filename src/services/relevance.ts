import type { RetrievedChunk } from '../types.js';

/**
 * 把两种检索模式的打分（以及 rerank 分数）归一到「越大越相关」的 0~1 区间。
 * rerank 的 relevance_score 若超出 0~1（部分交叉编码器返回未归一化的 logit）也会被夹到该区间，
 * 因此下面的相关度阈值可以不区分是否启用 rerank，用同一套判断标准。
 */
export function relevanceOf(chunk: RetrievedChunk): number {
  if (typeof chunk.score === 'number') return Math.max(0, Math.min(1, chunk.score));
  if (typeof chunk.distance === 'number' && Number.isFinite(chunk.distance)) {
    return Math.max(0, Math.min(1, 1 - chunk.distance));
  }
  return 0;
}
