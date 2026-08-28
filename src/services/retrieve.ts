import { config } from '../config.js';
import { embedder } from './embedder.js';
import { rewriteQuery } from './queryRewrite.js';
import { relevanceOf } from './relevance.js';
import { reranker } from './reranker.js';
import { explicitSourceScope, hybridSearch, nearVectorSearch, readScope } from './weaviate.js';
import { initDb, listDocumentsIn } from './db.js';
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
  const scope = explicitSourceScope(projectId);
  const wanted = new Set(chunks.map((c) => c.docId));
  const rows = listDocumentsIn(scope).filter((row) => wanted.has(row.docId));
  const metadata = new Map<string, (typeof rows)[number]>();
  // 当前项目优先于公共库，避免相同内容同时存在于两个桶时展示名随机漂移。
  for (const owner of scope.slice().reverse()) {
    for (const row of rows) if (row.projectId === owner) metadata.set(row.docId, row);
  }
  const retrievedAt = Date.now();
  return chunks.map((c) => {
    const row = metadata.get(c.docId);
    return {
      ...c,
      filename: row?.filename ?? '',
      sourceProjectId: row?.projectId,
      sourceVersion: row?.version,
      retrievedAt,
      stale: false,
    };
  });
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
export async function retrieveChunks(
  query: string,
  topK: number,
  projectId: string,
  docIds?: string[],
  signal?: AbortSignal,
): Promise<RetrievedChunk[]> {
  if (docIds && docIds.length === 0) return [];
  const rewrittenQuery = await rewriteQuery(query, signal);
  // 查询改写本质上是扩召回，不能替换用户原话。模型偶尔会删掉对 BM25 很关键的短词、符号或
  // 数字（例如 h=8），若只搜改写结果会产生随机漏召回。两路召回取并集，最终仍按原问题精排。
  const searchQueries = [...new Set([query.trim() || query, rewrittenQuery.trim() || query])];
  const { searchMode, hybridAlpha, minRelevance, filenameScope } = config.retrieval;
  const { enabled, candidateMultiplier } = config.rerank;
  // 小语料里 topK*4 往往只有 20 条，答案块可能紧邻高相关块却进不了 rerank 候选池。
  // 精排开启时至少给 40 条候选，确保跨页/跨分块事实有机会被二次判断。
  const candidateLimit = enabled ? Math.max(topK * candidateMultiplier, topK, 40) : topK;

  // 文件名匹配用用户的原话，不用改写后的 query：改写会把「XX周报」这类专名换掉或丢掉
  const filenameProjects = docIds ? explicitSourceScope(projectId) : readScope(projectId);
  const scoped = filenameScope ? narrowByFilename(query, filenameProjects, docIds) : { docIds, matches: [] };

  const vectors = await embedder.embed(searchQueries, signal);
  const search = async (limitedTo: string[] | undefined): Promise<RetrievedChunk[]> => {
    const batches = await Promise.all(
      searchQueries.map((searchQuery, index) =>
        searchMode === 'hybrid'
          ? hybridSearch(searchQuery, vectors[index], candidateLimit, hybridAlpha, projectId, limitedTo, signal)
          : nearVectorSearch(vectors[index], candidateLimit, projectId, limitedTo, signal),
      ),
    );
    return mergeSearchCandidates(batches.flat());
  };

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
      : await reranker.rerank(query, candidatesWithRelevance, topK, signal);

  const primary = ranked.filter((chunk) => (chunk.retrievalRelevance ?? relevanceOf(chunk)) >= minRelevance);
  const hits = expandWithAdjacentChunks(primary, candidatesWithRelevance, topK);
  return attachFilenames(hits, projectId);
}

/** 合并多路查询召回；同一分块只保留召回相关度更高的那份分数，并按相关度统一排序。 */
export function mergeSearchCandidates(chunks: RetrievedChunk[]): RetrievedChunk[] {
  const merged = new Map<string, RetrievedChunk>();
  for (const chunk of chunks) {
    const key = `${chunk.docId}#${chunk.chunkIndex}`;
    const previous = merged.get(key);
    const relevance = chunk.retrievalRelevance ?? relevanceOf(chunk);
    const previousRelevance = previous ? previous.retrievalRelevance ?? relevanceOf(previous) : -1;
    if (!previous || relevance > previousRelevance) merged.set(key, chunk);
  }
  return [...merged.values()].sort(
    (a, b) => (b.retrievalRelevance ?? relevanceOf(b)) - (a.retrievalRelevance ?? relevanceOf(a)),
  );
}

/**
 * 为每个精排命中补一个候选池中最相关的相邻块。很多 PDF 的问题落在说明句、答案落在下一块；
 * 只返回孤立命中会把答案从上下文窗口边缘切掉。总数仍严格不超过 topK。
 */
export function expandWithAdjacentChunks(
  ranked: RetrievedChunk[],
  candidates: RetrievedChunk[],
  topK: number,
): RetrievedChunk[] {
  if (ranked.length === 0 || topK <= 0) return [];
  const byKey = new Map(candidates.map((chunk) => [`${chunk.docId}#${chunk.chunkIndex}`, chunk]));
  const out: RetrievedChunk[] = [];
  const seen = new Set<string>();
  const push = (chunk: RetrievedChunk | undefined) => {
    if (!chunk || out.length >= topK) return;
    const key = `${chunk.docId}#${chunk.chunkIndex}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(chunk);
  };
  for (const chunk of ranked) {
    push(chunk);
    const neighbors = [
      byKey.get(`${chunk.docId}#${chunk.chunkIndex - 1}`),
      byKey.get(`${chunk.docId}#${chunk.chunkIndex + 1}`),
    ]
      .filter((item): item is RetrievedChunk => Boolean(item))
      .sort((a, b) => (b.retrievalRelevance ?? relevanceOf(b)) - (a.retrievalRelevance ?? relevanceOf(a)));
    push(neighbors[0]);
    if (out.length >= topK) break;
  }
  return out;
}
