import { config } from '../config.js';
import { embedder } from './embedder.js';
import { analyzeQuery, type QueryScope } from './queryRewrite.js';
import { relevanceOf } from './relevance.js';
import { reranker } from './reranker.js';
import { explicitSourceScope, hybridSearch, nearVectorSearch, readScope } from './weaviate.js';
import { initDb, resolveDocumentsIn } from './db.js';
import { narrowByFilename, stripFilenameMentions, type FilenameMatch } from './filenameScope.js';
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
  // 只按本次召回到的 docId 取元数据。拉全项目再在 JS 里筛，代价随项目文档数线性上涨
  // （5 万份文档实测 ~31ms/次，且是阻塞事件循环的同步开销），而这里最多只需要 topK 条。
  const rows = resolveDocumentsIn(scope, chunks.map((c) => c.docId));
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
  /**
   * 复用已经算好的查询准备结果（见 QueryPlan）。只有 chunk+document 这类「同一个问题跑多条
   * 召回链路」的场景会传：两条链路本来要各打一次改写 LLM、各做一次 embedding，共用一份
   * 之后请求数减半，两路召回看到的也一定是同一个检索式。
   */
  plan?: QueryPlan;
}

/**
 * 一次检索的「查询准备」结果：文件名收窄 -> 摘掉文件名 -> 查询改写 -> 向量化。
 *
 * 抽出来的原因有两个：chunk 与 document 两种召回粒度此前各写了一遍同样的流程（改一处
 * 忘一处就会让两路召回悄悄用上不同的检索式）；以及 chunk+document 模式下这段是纯重复
 * 的外部请求——一次 LLM 改写加一次 embedding，共用后直接省掉一半。
 */
export interface QueryPlan {
  /** 摘掉文件名提及后的用户原话，rerank 与文件名兜底都以它为准 */
  semanticQuery: string;
  /** 改写并摘掉文件名后的检索式；未开启改写时与 semanticQuery 相同 */
  rewrittenQuery: string;
  /** 问题问的是整份文档还是某个局部事实 */
  scope: QueryScope;
  /** 文件名命中后收窄出的检索范围；没命中时与调用方传入的 docIds 相同 */
  scopedDocIds?: string[];
  /** 命中的文件名，用于 trace 与「收窄后无召回则回退」的判断 */
  filenameMatches: FilenameMatch[];
  /** 实际拿去检索的查询串（原话 + 改写，去重后） */
  searchQueries: string[];
  /** 与 searchQueries 一一对应的查询向量 */
  vectors: number[][];
}

/** 见 QueryPlan。文件名匹配必须排在改写/向量化之前：命中的文件名要先从检索式里摘掉。 */
export async function planQuery(
  query: string,
  projectId: string,
  docIds?: string[],
  signal?: AbortSignal,
): Promise<QueryPlan> {
  const { filenameScope } = config.retrieval;
  // 文件名匹配用用户的原话，不用改写后的 query：改写会把「XX周报」这类专名换掉或丢掉。
  const filenameProjects = docIds ? explicitSourceScope(projectId) : readScope(projectId);
  const scoped = filenameScope ? narrowByFilename(query, filenameProjects, docIds) : { docIds, matches: [] };
  // 文件名已经把范围收窄到那几份文档了，留在检索式里只会带偏召回（详见 stripFilenameMentions）
  const semanticQuery = stripFilenameMentions(query, scoped.matches);

  const { rewritten, scope } = await analyzeQuery(semanticQuery, signal);
  // 改写结果再摘一次文件名：模型常把编号补回成「arXiv:2608.09867v1」这种更扎眼的形式。
  const rewrittenQuery = stripFilenameMentions(rewritten, scoped.matches);
  // 查询改写本质上是扩召回，不能替换用户原话。模型偶尔会删掉对 BM25 很关键的短词、符号或
  // 数字（例如 h=8），若只搜改写结果会产生随机漏召回。两路召回取并集，最终按 semanticQuery 精排。
  const searchQueries = [
    ...new Set([
      semanticQuery.trim() || semanticQuery,
      rewrittenQuery.trim() || semanticQuery,
      // 这里刻意不再把用户原话作为第三路召回兜底。试过：原话会把附录数值表格、参考文献
      // 这些「数字密集」块重新拉进候选池，而 rerank 面对中文 query + 英文文档时分辨力有限，
      // 反而会把它们排到正文前面——等于把刚摘掉的噪声又放回来了。
    ]),
  ];

  return {
    semanticQuery,
    rewrittenQuery,
    scope,
    scopedDocIds: scoped.docIds,
    filenameMatches: scoped.matches,
    searchQueries,
    vectors: await embedder.embed(searchQueries, signal),
  };
}

interface SearchArgs {
  plan: QueryPlan;
  /** 每路查询各取多少条候选 */
  limit: number;
  searchMode: SearchMode;
  projectId: string;
  /** 调用方给定的原始检索范围，收窄后无召回时回退到它 */
  docIds?: string[];
  /** 召回粒度：分块向量 或 文档摘要向量 */
  mode: 'chunk' | 'document_summary';
  signal?: AbortSignal;
}

/**
 * 多路查询召回 + 融合 + 回填召回相关度。chunk / document 两条链路共用。
 *
 * 收窄后一条都没召回：说明文件名虽然对上了，但这份文档里没有能回答该问题的内容。
 * 与其返回空，不如退回全库再搜一次——文件名只是个定位提示，不该把答案挡在外面。
 */
async function searchCandidates(args: SearchArgs): Promise<RetrievedChunk[]> {
  const { plan, limit, searchMode, projectId, docIds, mode, signal } = args;
  const { hybridAlpha } = config.retrieval;

  const run = async (limitedTo: string[] | undefined): Promise<RetrievedChunk[]> => {
    const batches = await Promise.all(
      plan.searchQueries.map((searchQuery, index) =>
        searchMode === 'hybrid'
          ? hybridSearch(searchQuery, plan.vectors[index], limit, hybridAlpha, projectId, limitedTo, signal, mode)
          : nearVectorSearch(plan.vectors[index], limit, projectId, limitedTo, signal, mode),
      ),
    );
    return mergeSearchCandidates(batches.flat());
  };

  let candidates = await run(plan.scopedDocIds);
  if (candidates.length === 0 && plan.filenameMatches.length > 0) {
    logger.debug('[retrieve] 按文件名收窄后无召回，退回原范围重新检索');
    candidates = await run(docIds);
  }
  return candidates.map((candidate) => ({ ...candidate, retrievalRelevance: relevanceOf(candidate) }));
}

/** 检索范围被调用方显式清空（例如 Playground 里停用了全部来源）时的空 trace */
function emptyTrace(query: string, topK: number, searchMode: SearchMode, recallMode?: RecallMode): RetrieveTrace {
  return {
    rewrittenQuery: query,
    searchMode,
    recallMode,
    topK,
    candidates: 0,
    reranked: false,
    filenameMatched: 0,
    dropped: 0,
    hits: 0,
    retrieveMs: 0,
    strategy: 'search',
  };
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
  const searchMode = options?.searchMode ?? config.retrieval.searchMode;
  // 调用方明确传了空的检索范围（例如 Playground 里用户停用了全部来源）：不查库直接返回。
  // 仍然发一份 trace，否则界面上「检索过程」会整个消失，看着像功能坏了而不是「没得可检索」。
  if (docIds && docIds.length === 0) {
    options?.onTrace?.(emptyTrace(query, topK, searchMode));
    return [];
  }
  const { minRelevance } = config.retrieval;
  const { enabled, candidateMultiplier } = config.rerank;
  // 小语料里 topK*4 往往只有 20 条，答案块可能紧邻高相关块却进不了 rerank 候选池。
  // 精排开启时至少给 40 条候选，确保跨页/跨分块事实有机会被二次判断。
  const candidateLimit = enabled ? Math.max(topK * candidateMultiplier, topK, 40) : topK;

  const plan = options?.plan ?? (await planQuery(query, projectId, docIds, signal));

  // 全局性问题（「这篇论文有哪些关键结论」）且范围已收窄到一两份文档：按目录取正文，
  // 不走 topK 语义召回。理由见 buildGlobalContext——答案不在某几个分块里，而在整体结构中。
  const globalDocs = plan.scopedDocIds ?? docIds;
  if (
    options?.allowOutline &&
    config.retrieval.globalContextEnabled &&
    plan.scope === 'global' &&
    globalDocs &&
    globalDocs.length > 0 &&
    globalDocs.length <= MAX_GLOBAL_DOCS
  ) {
    const outline = await buildGlobalContext(globalDocs, projectId, signal);
    // 取不到内容（文档已被删、或全部分块为空）时不硬撑，落回下面的普通检索
    if (outline.length > 0) {
      options?.onTrace?.({
        rewrittenQuery: plan.rewrittenQuery,
        searchMode,
        topK,
        candidates: outline.length,
        reranked: false,
        filenameMatched: plan.filenameMatches.length,
        dropped: 0,
        hits: outline.length,
        retrieveMs: Date.now() - startedAt,
        strategy: 'outline',
      });
      return attachFilenames(outline, projectId);
    }
    logger.debug('[retrieve] 全局问题按目录取正文为空，退回普通检索');
  }

  const candidates = await searchCandidates({
    plan,
    limit: candidateLimit,
    searchMode,
    projectId,
    docIds,
    mode: 'chunk',
    signal,
  });

  // rerank 多要一些名额，好让章节权重还有得挑：附录常占一份文档八成以上的分块，
  // 若直接让交叉编码器截到 topK，正文可能一条都剩不下（rerank 对中文 query + 英文
  // 文档的分辨力有限，实测会把数值表格排在结论前面）。多要的部分下面按权重重排后截掉。
  const rerankLimit = Math.max(topK * 2, topK + 5);
  const ranked =
    !enabled || candidates.length === 0
      ? [...candidates].sort((a, b) => weightedRelevance(b) - weightedRelevance(a)).slice(0, topK)
      : (await reranker.rerank(plan.semanticQuery, candidates, rerankLimit, signal))
          .map((chunk, position) => ({ chunk, position }))
          // rerank 的绝对分数刻度不可跨查询比较，但同一次查询内的名次是可信的，
          // 于是按「名次分 × 章节权重」重排：权重只在名次接近时起作用，不会翻盘。
          .sort((a, b) => rankScore(b.chunk, b.position) - rankScore(a.chunk, a.position))
          .slice(0, topK)
          .map(({ chunk }) => chunk);

  const floor = relevanceFloor(searchMode, minRelevance, candidates);
  const primary = ranked.filter((chunk) => (chunk.retrievalRelevance ?? relevanceOf(chunk)) >= floor);
  const hits = expandWithAdjacentChunks(primary, candidates, topK);
  options?.onTrace?.({
    rewrittenQuery: plan.rewrittenQuery,
    searchMode,
    topK,
    candidates: candidates.length,
    reranked: enabled && candidates.length > 0,
    filenameMatched: plan.filenameMatches.length,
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
  const searchMode = options?.searchMode ?? config.retrieval.searchMode;
  if (docIds && docIds.length === 0) {
    options?.onTrace?.(emptyTrace(query, topK, searchMode, 'document'));
    return [];
  }

  const { minRelevance } = config.retrieval;
  const plan = options?.plan ?? (await planQuery(query, projectId, docIds, signal));
  const candidates = await searchCandidates({
    plan,
    limit: Math.max(topK * 2, 20),
    searchMode,
    projectId,
    docIds,
    mode: 'document_summary',
    signal,
  });

  const ranked = [...candidates]
    .sort((a, b) => (b.retrievalRelevance ?? relevanceOf(b)) - (a.retrievalRelevance ?? relevanceOf(a)))
    .slice(0, topK);

  const floor = relevanceFloor(searchMode, minRelevance, candidates);
  const hits = ranked.filter((chunk) => (chunk.retrievalRelevance ?? relevanceOf(chunk)) >= floor);
  options?.onTrace?.({
    rewrittenQuery: plan.rewrittenQuery,
    searchMode,
    recallMode: 'document',
    topK,
    candidates: candidates.length,
    reranked: false,
    filenameMatched: plan.filenameMatches.length,
    dropped: ranked.length - hits.length,
    hits: hits.length,
    retrieveMs: Date.now() - startedAt,
    strategy: 'search',
  });
  return attachFilenames(hits, projectId);
}

/**
 * 混合召回里留给「文档级摘要命中」的名额上限（占 topK 的比例）。
 *
 * 文档摘要块讲的是「这份文档大致在谈什么」，用来补一层来源广度；真正能回答具体问题的
 * 证据仍在分块里。之前的实现是 `[...docs, ...chunks].slice(topK)`——文档命中排在最前，
 * topK 较小时能把分块召回整个挤掉，等于把 chunk+document 悄悄退化成了 document 模式。
 */
const DOCUMENT_SLOT_RATIO = 0.4;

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

  // 两路召回共用同一份查询准备：省掉重复的改写 LLM 调用与 embedding，也保证两路看到的
  // 是同一个检索式（此前各算各的，改写带随机性时两路可能搜的根本不是一句话）。
  const plan = options?.plan ?? (await planQuery(query, projectId, docIds, signal));
  const [chunks, docs] = await Promise.all([
    retrieveChunks(query, topK, projectId, docIds, signal, { ...options, plan, recallMode: 'chunk' }),
    retrieveDocuments(query, topK, projectId, docIds, signal, { ...options, plan, recallMode: 'document' }),
  ]);

  const seen = new Set<string>();
  const out: RetrievedChunk[] = [];
  const push = (chunk: RetrievedChunk) => {
    const key = `${chunk.docId}#${chunk.chunkIndex}`;
    if (seen.has(key) || out.length >= topK) return;
    seen.add(key);
    out.push(chunk);
  };
  // 先按名额上限收几条文档级命中（保证广度），再让分块召回按名次填满剩余位置；
  // 分块不够时文档命中可以继续补位，反之亦然，总数严格不超过 topK。
  const documentSlots = Math.min(docs.length, Math.max(1, Math.floor(topK * DOCUMENT_SLOT_RATIO)));
  for (const doc of docs.slice(0, documentSlots)) push(doc);
  for (const chunk of chunks) push(chunk);
  for (const doc of docs) push(doc);
  return out;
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

/**
 * 合并多路查询召回；同一分块只保留召回相关度更高的那份分数，并按相关度统一排序。
 *
 * 试过换成 RRF（按各路内部名次融合，`1/(60+名次)`）：动机是 hybrid 模式的融合分只有同一次
 * 查询内的相对次序有意义，跨查询直接比大小等于混用刻度。但在 common 库上实测两者指标完全
 * 打平（关掉 rerank 单独测 RRF 唯一能起作用的那条路径：MRR 0.883 -> 0.881，区间重叠），
 * 原因是这份语料 BM25 侧几乎给不出信号（见 docs/evaluation.md 的 HYBRID_ALPHA 扫描），原话与改写两路
 * 召回的名次高度重合，「融合」无从发挥。换一份 BM25 有效的语料再评估，别凭直觉先加复杂度。
 */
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
 *
 * 名额分配按「主命中 -> 它的邻块」逐个轮转（topK 有限时优先保证靠前的主命中带上下文），
 * 但返回顺序是「全部主命中在前、邻块在后」：邻块是补上下文的配角，夹在主命中中间会把
 * 第二、第三条真正的答案往后推——喂给 LLM 时最相关的内容不在最前面，评测里也白白拉低 MRR。
 */
export function expandWithAdjacentChunks(
  ranked: RetrievedChunk[],
  candidates: RetrievedChunk[],
  topK: number,
): RetrievedChunk[] {
  if (ranked.length === 0 || topK <= 0) return [];
  const byKey = new Map(candidates.map((chunk) => [`${chunk.docId}#${chunk.chunkIndex}`, chunk]));
  const primary: RetrievedChunk[] = [];
  const neighbors: RetrievedChunk[] = [];
  const seen = new Set<string>();
  const push = (into: RetrievedChunk[], chunk: RetrievedChunk | undefined) => {
    if (!chunk || primary.length + neighbors.length >= topK) return;
    const key = `${chunk.docId}#${chunk.chunkIndex}`;
    if (seen.has(key)) return;
    seen.add(key);
    into.push(chunk);
  };
  for (const chunk of ranked) {
    push(primary, chunk);
    const adjacent = [
      byKey.get(`${chunk.docId}#${chunk.chunkIndex - 1}`),
      byKey.get(`${chunk.docId}#${chunk.chunkIndex + 1}`),
    ]
      .filter((item): item is RetrievedChunk => Boolean(item))
      .sort((a, b) => (b.retrievalRelevance ?? relevanceOf(b)) - (a.retrievalRelevance ?? relevanceOf(a)));
    push(neighbors, adjacent[0]);
    if (primary.length + neighbors.length >= topK) break;
  }
  return [...primary, ...neighbors];
}
