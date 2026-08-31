import { config } from '../config.js';
import { embedder } from './embedder.js';
import { analyzeQuery } from './queryRewrite.js';
import { relevanceOf } from './relevance.js';
import { reranker } from './reranker.js';
import { explicitSourceScope, hybridSearch, nearVectorSearch, readScope } from './weaviate.js';
import { initDb, listDocumentsIn } from './db.js';
import { narrowByFilename, stripFilenameMentions } from './filenameScope.js';
import { buildGlobalContext, MAX_GLOBAL_DOCS } from './globalContext.js';
import { sectionWeightOf } from './sections.js';
import { logger } from '../logger.js';
import type { RetrievedChunk, RecallMode, RetrieveTrace, SearchMode } from '../types.js';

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
 * 服务的分数刻度与向量/混合检索不同，不能拿来与该阈值直接比较，故在 rerank 前保留召回相关度；
 * 阈值本身也要按检索模式换算，见 relevanceFloor。
 */
export interface RetrieveOptions {
  /** 覆盖 SEARCH_MODE：Playground 允许逐次请求切换向量 / 混合检索 */
  searchMode?: SearchMode;
  /** 覆盖召回粒度：chunk / document / chunk+document */
  recallMode?: RecallMode;
  /** 传入则采集本次召回的过程快照（见 RetrieveTrace）；不传则完全不额外计时 */
  onTrace?: (trace: RetrieveTrace) => void;
  /**
   * 允许「全局性问题按目录取正文」这条路径（见 buildGlobalContext）。默认关闭，只有问答
   * 链路会打开：Agent Editor 的改写、行内续写传进来的是一段待编辑的正文而不是问题，
   * 让它们切到「整篇文档」策略只会把几万字符塞进改写 prompt，既慢又跑题。
   */
  allowOutline?: boolean;
}

export async function retrieveChunks(
  query: string,
  topK: number,
  projectId: string,
  docIds?: string[],
  signal?: AbortSignal,
  options?: RetrieveOptions,
): Promise<RetrievedChunk[]> {
  const startedAt = options?.onTrace ? Date.now() : 0;
  // 调用方明确传了空的检索范围（例如 Playground 里用户停用了全部来源）：不查库直接返回。
  // 仍然发一份 trace，否则界面上「检索过程」会整个消失，看着像功能坏了而不是「没得可检索」。
  if (docIds && docIds.length === 0) {
    options?.onTrace?.({
      rewrittenQuery: query,
      searchMode: options?.searchMode ?? config.retrieval.searchMode,
      topK,
      candidates: 0,
      reranked: false,
      filenameMatched: 0,
      dropped: 0,
      hits: 0,
      retrieveMs: 0,
      strategy: 'search',
    });
    return [];
  }
  const { hybridAlpha, minRelevance, filenameScope } = config.retrieval;
  const searchMode = options?.searchMode ?? config.retrieval.searchMode;
  const { enabled, candidateMultiplier } = config.rerank;
  // 小语料里 topK*4 往往只有 20 条，答案块可能紧邻高相关块却进不了 rerank 候选池。
  // 精排开启时至少给 40 条候选，确保跨页/跨分块事实有机会被二次判断。
  const candidateLimit = enabled ? Math.max(topK * candidateMultiplier, topK, 40) : topK;

  // 文件名匹配用用户的原话，不用改写后的 query：改写会把「XX周报」这类专名换掉或丢掉。
  // 必须排在改写/向量化之前：命中的文件名要先从检索式里摘掉，再拿去改写和 embed。
  const filenameProjects = docIds ? explicitSourceScope(projectId) : readScope(projectId);
  const scoped = filenameScope ? narrowByFilename(query, filenameProjects, docIds) : { docIds, matches: [] };
  // 文件名已经把范围收窄到那几份文档了，留在检索式里只会带偏召回（详见 stripFilenameMentions）
  const semanticQuery = stripFilenameMentions(query, scoped.matches);

  const { rewritten: rewrittenQuery, scope } = await analyzeQuery(semanticQuery, signal);
  // 查询改写本质上是扩召回，不能替换用户原话。模型偶尔会删掉对 BM25 很关键的短词、符号或
  // 数字（例如 h=8），若只搜改写结果会产生随机漏召回。两路召回取并集，最终按 semanticQuery 精排。
  // 改写结果再摘一次文件名：模型常把编号补回成「arXiv:2608.09867v1」这种更扎眼的形式。
  const rewrittenSearchQuery = stripFilenameMentions(rewrittenQuery, scoped.matches);
  const searchQueries = [
    ...new Set([
      semanticQuery.trim() || semanticQuery,
      rewrittenSearchQuery.trim() || semanticQuery,
      // 这里刻意不再把用户原话作为第三路召回兜底。试过：原话会把附录数值表格、参考文献
      // 这些「数字密集」块重新拉进候选池，而 rerank 面对中文 query + 英文文档时分辨力有限，
      // 反而会把它们排到正文前面——等于把刚摘掉的噪声又放回来了。
    ]),
  ];

  // 全局性问题（「这篇论文有哪些关键结论」）且范围已收窄到一两份文档：按目录取正文，
  // 不走 topK 语义召回。理由见 buildGlobalContext——答案不在某几个分块里，而在整体结构中。
  const globalDocs = scoped.docIds ?? docIds;
  if (
    options?.allowOutline &&
    config.retrieval.globalContextEnabled &&
    scope === 'global' &&
    globalDocs &&
    globalDocs.length > 0 &&
    globalDocs.length <= MAX_GLOBAL_DOCS
  ) {
    const outline = await buildGlobalContext(globalDocs, projectId, signal);
    // 取不到内容（文档已被删、或全部分块为空）时不硬撑，落回下面的普通检索
    if (outline.length > 0) {
      options?.onTrace?.({
        rewrittenQuery: rewrittenSearchQuery,
        searchMode,
        topK,
        candidates: outline.length,
        reranked: false,
        filenameMatched: scoped.matches.length,
        dropped: 0,
        hits: outline.length,
        retrieveMs: Date.now() - startedAt,
        strategy: 'outline',
      });
      return attachFilenames(outline, projectId);
    }
    logger.debug('[retrieve] 全局问题按目录取正文为空，退回普通检索');
  }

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
  // rerank 多要一些名额，好让章节权重还有得挑：附录常占一份文档八成以上的分块，
  // 若直接让交叉编码器截到 topK，正文可能一条都剩不下（rerank 对中文 query + 英文
  // 文档的分辨力有限，实测会把数值表格排在结论前面）。多要的部分下面按权重重排后截掉。
  const rerankLimit = Math.max(topK * 2, topK + 5);
  const ranked =
    !enabled || candidatesWithRelevance.length === 0
      ? [...candidatesWithRelevance]
          .sort((a, b) => weightedRelevance(b) - weightedRelevance(a))
          .slice(0, topK)
      : (await reranker.rerank(semanticQuery, candidatesWithRelevance, rerankLimit, signal))
          .map((chunk, position) => ({ chunk, position }))
          // rerank 的绝对分数刻度不可跨查询比较，但同一次查询内的名次是可信的，
          // 于是按「名次分 × 章节权重」重排：权重只在名次接近时起作用，不会翻盘。
          .sort((a, b) => rankScore(b.chunk, b.position) - rankScore(a.chunk, a.position))
          .slice(0, topK)
          .map(({ chunk }) => chunk);

  const floor = relevanceFloor(searchMode, minRelevance, candidatesWithRelevance);
  const primary = ranked.filter((chunk) => (chunk.retrievalRelevance ?? relevanceOf(chunk)) >= floor);
  const hits = expandWithAdjacentChunks(primary, candidatesWithRelevance, topK);
  options?.onTrace?.({
    rewrittenQuery: rewrittenSearchQuery,
    searchMode,
    topK,
    candidates: candidatesWithRelevance.length,
    reranked: enabled && candidatesWithRelevance.length > 0,
    filenameMatched: scoped.matches.length,
    dropped: ranked.length - primary.length,
    hits: hits.length,
    retrieveMs: Date.now() - startedAt,
    strategy: 'search',
  });
  return attachFilenames(hits, projectId);
}

export async function retrieveDocuments(
  query: string,
  topK: number,
  projectId: string,
  docIds?: string[],
  signal?: AbortSignal,
  options?: RetrieveOptions,
): Promise<RetrievedChunk[]> {
  const startedAt = options?.onTrace ? Date.now() : 0;
  if (docIds && docIds.length === 0) {
    options?.onTrace?.({
      rewrittenQuery: query,
      searchMode: options?.searchMode ?? config.retrieval.searchMode,
      recallMode: 'document',
      topK,
      candidates: 0,
      reranked: false,
      filenameMatched: 0,
      dropped: 0,
      hits: 0,
      retrieveMs: 0,
      strategy: 'search',
    });
    return [];
  }

  const { hybridAlpha, minRelevance, filenameScope } = config.retrieval;
  const searchMode = options?.searchMode ?? config.retrieval.searchMode;
  const filenameProjects = docIds ? explicitSourceScope(projectId) : readScope(projectId);
  const scoped = filenameScope ? narrowByFilename(query, filenameProjects, docIds) : { docIds, matches: [] };
  const semanticQuery = stripFilenameMentions(query, scoped.matches);
  const { rewritten: rewrittenQuery } = await analyzeQuery(semanticQuery, signal);
  const rewrittenSearchQuery = stripFilenameMentions(rewrittenQuery, scoped.matches);
  const searchQueries = [...new Set([semanticQuery.trim() || semanticQuery, rewrittenSearchQuery.trim() || semanticQuery])];
  const vectors = await embedder.embed(searchQueries, signal);
  const search = async (limitedTo: string[] | undefined): Promise<RetrievedChunk[]> => {
    const batches = await Promise.all(
      searchQueries.map((searchQuery, index) =>
        searchMode === 'hybrid'
          ? hybridSearch(searchQuery, vectors[index], Math.max(topK * 2, 20), hybridAlpha, projectId, limitedTo, signal, 'document_summary')
          : nearVectorSearch(vectors[index], Math.max(topK * 2, 20), projectId, limitedTo, signal, 'document_summary'),
      ),
    );
    return mergeSearchCandidates(batches.flat());
  };

  let candidates = await search(scoped.docIds);
  if (candidates.length === 0 && scoped.matches.length > 0) {
    logger.debug('[retrieve] 文档召回按文件名收窄后无命中，退回原范围重新检索');
    candidates = await search(docIds);
  }

  const candidatesWithRelevance = candidates.map((candidate) => ({
    ...candidate,
    retrievalRelevance: relevanceOf(candidate),
  }));

  const ranked = [...candidatesWithRelevance]
    .sort((a, b) => (b.retrievalRelevance ?? relevanceOf(b)) - (a.retrievalRelevance ?? relevanceOf(a)))
    .slice(0, topK);

  const floor = relevanceFloor(searchMode, minRelevance, candidatesWithRelevance);
  const hits = ranked.filter((chunk) => (chunk.retrievalRelevance ?? relevanceOf(chunk)) >= floor);
  options?.onTrace?.({
    rewrittenQuery: rewrittenSearchQuery,
    searchMode,
    recallMode: 'document',
    topK,
    candidates: candidatesWithRelevance.length,
    reranked: false,
    filenameMatched: scoped.matches.length,
    dropped: ranked.length - hits.length,
    hits: hits.length,
    retrieveMs: Date.now() - startedAt,
    strategy: 'search',
  });
  return attachFilenames(hits, projectId);
}

export async function retrieveByMode(
  query: string,
  topK: number,
  projectId: string,
  docIds?: string[],
  signal?: AbortSignal,
  options?: RetrieveOptions,
): Promise<RetrievedChunk[]> {
  const recallMode = options?.recallMode ?? 'chunk+document';
  if (recallMode === 'chunk') return retrieveChunks(query, topK, projectId, docIds, signal, options);
  if (recallMode === 'document') return retrieveDocuments(query, topK, projectId, docIds, signal, options);

  const [chunks, docs] = await Promise.all([
    retrieveChunks(query, topK, projectId, docIds, signal, { ...options, recallMode: 'chunk' }),
    retrieveDocuments(query, topK, projectId, docIds, signal, { ...options, recallMode: 'document' }),
  ]);
  const merged = [...docs, ...chunks].filter((chunk, index, array) => {
    const key = `${chunk.docId}#${chunk.chunkIndex}`;
    return array.findIndex((item) => `${item.docId}#${item.chunkIndex}` === key) === index;
  });
  return merged.slice(0, topK);
}

/**
 * 章节权重只参与「排序」，绝不参与「相关度阈值」。
 *
 * 两者混在一起会造成双重惩罚：参考文献分块先被权重压低排序，又因为压低后的分数够不到
 * 阈值被整批剔除——于是「这篇论文引用了哪些参考文献」这种参考文献才是正确答案的问题，
 * 反而一条都召不回。retrievalRelevance 因此保持为纯粹的召回相关度（「这块内容与问题
 * 沾不沾边」），章节权重只在决定名次时叠加。
 */
function weightedRelevance(chunk: RetrievedChunk): number {
  return (chunk.retrievalRelevance ?? relevanceOf(chunk)) * sectionWeightOf(chunk);
}

/**
 * rerank 名次 + 章节权重的合成分。名次分取 1/(1+名次)（与 RRF 同构），衰减快，
 * 保证章节权重只在名次相近时起作用：一条真正切题的附录内容不会因为身在附录就被埋掉，
 * 但一堆"名次差不多"的附录表格会整体让位给正文。
 */
function rankScore(chunk: RetrievedChunk, position: number): number {
  return (1 / (1 + position)) * sectionWeightOf(chunk);
}

/**
 * 相关度阈值要按检索模式换算，不能两种模式共用一个绝对值。
 *
 * vector 模式的相关度由余弦距离换算而来，是有绝对意义的（0.05 就是「几乎不沾边」）。
 * 但 hybrid 模式拿到的是 Weaviate 的融合分（rankedFusion，量级约 1/(60+rank)，再乘上
 * 无 BM25 命中时的惩罚系数），本身只有同一次查询内的相对次序意义：中文提问、英文文档时
 * BM25 一条都不命中，全部候选都会被惩罚到 0.05 以下——于是明明召回到了正确段落，却被
 * 整批丢掉，界面上表现为「根据现有资料无法回答」。
 *
 * 所以 hybrid 下把阈值理解成「相对最佳候选的比例」：只砍掉明显掉队的长尾，不再因为融合分
 * 的绝对量级误杀整批结果。
 */
export function relevanceFloor(searchMode: SearchMode, minRelevance: number, candidates: RetrievedChunk[]): number {
  if (searchMode !== 'hybrid') return minRelevance;
  const best = Math.max(0, ...candidates.map((c) => c.retrievalRelevance ?? relevanceOf(c)));
  return best * minRelevance;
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
