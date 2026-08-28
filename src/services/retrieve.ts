import { config } from '../config.js';
import { embedder } from './embedder.js';
import { rewriteQuery } from './queryRewrite.js';
import { relevanceOf } from './relevance.js';
import { reranker } from './reranker.js';
import { hybridSearch, nearVectorSearch, readScope } from './weaviate.js';
import { initDb, resolveFilenames } from './db.js';
import { narrowByFilename } from './filenameScope.js';
import { logger } from '../logger.js';
import type { RetrievedChunk } from '../types.js';

/**
 * 给召回结果回填展示用的文件名。向量库里只有 docId，文件名是业务属性，统一在这里做一次
 * 关联查询补上，检索链路上游（RAG / Agent / 接口层）拿到的就是带文件名的完整结果。
 * 查不到（文档已被删、或 SQLite 里没有映射）时留空串，由展示层决定怎么兜底。
 */
export function attachFilenames(chunks: RetrievedChunk[], projectId: string): RetrievedChunk[] {
  if (chunks.length === 0) return chunks;
  initDb();
  const names = resolveFilenames(readScope(projectId), chunks.map((c) => c.docId));
  return chunks.map((c) => ({ ...c, filename: names.get(c.docId) ?? '' }));
}

/**
 * 统一检索入口：查询改写（可选）-> Query 向量化 -> 向量/混合检索召回候选池 -> 可选 rerank 精排
 * -> 截到 topK -> 按召回相关度阈值剔除弱相关分块。启用 rerank 时先按 candidateMultiplier 倍数扩大
 * 候选池，再用交叉编码器二次排序，弥补向量/BM25 融合分数在细粒度语义相关性上的不足；
 * 未配置 rerank 服务、未开启查询改写时行为与之前一致。
 *
 * 相关度阈值放在 rerank/topK 截断之后过滤：向量检索总会凑够 K 个结果，即便全部弱相关，
 * 与其把这些内容喂给 LLM 制造幻觉，不如直接丢弃——上游据此展示"（无相关资料）"。但 rerank
 * 服务的分数刻度与向量/混合检索不同，不能拿来与该阈值直接比较，故在 rerank 前保留召回相关度。
 */
export async function retrieveChunks(query: string, topK: number, projectId: string, docIds?: string[]): Promise<RetrievedChunk[]> {
  if (docIds && docIds.length === 0) return [];
  const searchQuery = await rewriteQuery(query);
  const { searchMode, hybridAlpha, minRelevance, filenameScope } = config.retrieval;
  const { enabled, candidateMultiplier } = config.rerank;
  const candidateLimit = enabled ? Math.max(topK * candidateMultiplier, topK) : topK;

  // 文件名匹配用用户的原话，不用改写后的 query：改写会把「XX周报」这类专名换掉或丢掉
  const scoped = filenameScope ? narrowByFilename(query, readScope(projectId), docIds) : { docIds, matches: [] };

  const [vector] = await embedder.embed([searchQuery]);
  const search = (limitedTo: string[] | undefined): Promise<RetrievedChunk[]> =>
    searchMode === 'hybrid'
      ? hybridSearch(searchQuery, vector, candidateLimit, hybridAlpha, projectId, limitedTo)
      : nearVectorSearch(vector, candidateLimit, projectId, limitedTo);

  let candidates = await search(scoped.docIds);
  // 收窄后一条都没召回：说明文件名虽然对上了，但这份文档里没有能回答该问题的内容。
  // 与其返回空，不如退回全库再搜一次——文件名只是个定位提示，不该把答案挡在外面。
  if (candidates.length === 0 && scoped.matches.length > 0) {
    logger.debug('[retrieve] 按文件名收窄后无召回，退回原范围重新检索');
    candidates = await search(docIds);
  }

  const candidatesWithRelevance = candidates.map((candidate) => ({
    ...candidate,
    retrievalRelevance: relevanceOf(candidate),
  }));
  const ranked =
    !enabled || candidatesWithRelevance.length === 0
      ? candidatesWithRelevance.slice(0, topK)
      : await reranker.rerank(searchQuery, candidatesWithRelevance, topK);

  const hits = ranked.filter((chunk) => (chunk.retrievalRelevance ?? relevanceOf(chunk)) >= minRelevance);
  return attachFilenames(hits, projectId);
}
