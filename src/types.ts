/** 分块元数据（以 JSON 字符串存入 Weaviate 的 metadata 字段） */
export interface ChunkMetadata {
  /** 直接上级标题，无标题时为空串 */
  heading: string;
  /** 一级标题到当前标题的完整路径 */
  headingPath: string[];
  /** 当前标题层级（1~6），无标题为 0 */
  level: number;
  /** 该分块在所属标题小节内的序号 */
  blockIndex: number;
  /** 所属标题小节被切成了几个分块 */
  blockChunks: number;
  /** 所在页码（仅 PDF 等含分页符的来源，从 1 开始） */
  page?: number;
}

export interface Chunk {
  /** 分块在文档内的序号 */
  index: number;
  /** 分块文本 */
  text: string;
  /** 文档标识：解析后文本的 sha256（内容寻址，与文件名/路径无关） */
  docId: string;
  /** 附加元数据（ChunkMetadata 的 JSON 字符串） */
  metadata: string;
}

export interface RetrievedChunk {
  text: string;
  /** 文档标识（解析后文本的 sha256），向量库里唯一认这个字段 */
  docId: string;
  /**
   * 原始文件名，仅供展示。向量库里不存，由业务层（SQLite documents 表）按 docId
   * 关联查出来后回填；查不到（文档已删除等）时为空串。
   */
  filename: string;
  chunkIndex: number;
  metadata: string;
  /** 与查询向量的余弦距离，越小越相似（纯向量检索时返回） */
  distance?: number;
  /** 混合检索的融合得分，越大越相关（hybrid 检索时返回） */
  score?: number;
  /**
   * rerank 前的归一化召回相关度（0~1）。交叉编码器的 score 与召回分数不共享刻度，
   * 因此启用 rerank 后仍以此字段判断是否达到最小召回阈值。章节权重（services/sections.ts）
   * 刻意不计入这里：它只影响排序，不该影响「相关不相关」的判断。
   */
  retrievalRelevance?: number;
  /** 向量与文档元数据实际所属的项目桶（项目自身或公共库） */
  sourceProjectId?: string;
  /** 首次引用时的业务版本，用于恢复历史会话时判断来源是否已更新 */
  sourceVersion?: number;
  /** 首次引用时间 */
  retrievedAt?: number;
  /** 该来源自本条被首次引用后是否已被重新入库（新版本内容可能已不同） */
  stale?: boolean;
}

export interface PdfParseResult {
  /** 从 PDF 提取出的文本（pdftotext 提取产物） */
  text: string;
  meta?: unknown;
}

/** 检索模式：纯向量 或 向量+BM25 混合 */
export type SearchMode = 'vector' | 'hybrid';
export type RecallMode = 'chunk' | 'document' | 'chunk+document';

/**
 * 单次召回的过程快照。Playground 用它把「RAG 到底做了什么」摊开给用户看：
 * 改写后的 query、候选池规模、被相关度阈值丢掉多少条、耗时。
 * 只在调用方显式传入 onTrace 时才采集，默认链路零开销。
 */
export interface RetrieveTrace {
  /** 查询改写后的 query；未改写时与原问题相同 */
  rewrittenQuery: string;
  searchMode: SearchMode;
  recallMode?: RecallMode;
  topK: number;
  /** 召回候选池大小（rerank 之前、去重之后） */
  candidates: number;
  /** 本次是否走了交叉编码器精排 */
  reranked: boolean;
  /** 被文件名匹配收窄命中的文档数 */
  filenameMatched: number;
  /** 被最小相关度阈值剔除的分块数 */
  dropped: number;
  /** 最终返回给上游的分块数 */
  hits: number;
  /** 召回总耗时（毫秒） */
  retrieveMs: number;
  /**
   * 本轮走的检索策略：
   * - search：常规「向量/混合检索 -> 精排 -> topK」
   * - outline：全局性问题（「整篇讲了什么」）按目录直接取正文，不做 topK 截断
   */
  strategy: RetrieveStrategy;
}

/** 见 RetrieveTrace.strategy */
export type RetrieveStrategy = 'search' | 'outline';
