import type { RetrieveStrategy } from '../types.js';

/**
 * 标准答案所在的分块（gold chunk）。评测用例的 ground truth 不是人工写的关键词，
 * 而是「这个问题应该召回哪一块已入库内容」——所以它天然绑定目标项目的真实语料。
 */
export interface GoldChunk {
  /** 目标文档标识（与 Weaviate 里的 docId 字段一致，即解析后文本的 sha256） */
  docId: string;
  /** 生成时该文档的文件名，仅为让数据集可读，判定一律只认 docId */
  filename?: string;
  /** 分块序号；重新入库改了 CHUNK_SIZE 后可能漂移，此时靠 snippet 兜底 */
  chunkIndex?: number;
  /** 分块正文片段，用于 chunkIndex 漂移后仍能认出同一块内容 */
  snippet?: string;
}

export interface EvalCase {
  id: string;
  query: string;
  /** 分组标签，用于按类别拆分指标；生成时由 LLM 标注，可留空 */
  category?: string;
  /** 首选判定依据：命中该分块即算召回正确 */
  gold?: GoldChunk;
  /**
   * 全局性问题（「整篇讲了什么」「有哪些关键结论」）的判定依据：这些分块必须**全部**
   * 出现在召回结果里，不看名次只看覆盖。
   *
   * 这类问题不能沿用 gold 那套「第一个命中的名次」：正确答案本来就散落在多个章节，
   * 而「按目录取正文」策略是按原文顺序返回的，名次只反映章节在文中的位置、与召回质量无关。
   * 拿它算 MRR 只会得到一个看着很差、其实没有含义的数字。
   */
  goldAll?: GoldChunk[];
  /**
   * 断言本轮应当走哪条检索策略。用来守住两个方向的回归：全局性问题没能切到按目录取正文，
   * 以及普通问题被误判成全局、把整篇文档灌进上下文。
   */
  expectStrategy?: RetrieveStrategy;
  /** 兜底判定依据（手写用例常用）：某个分块正文需同时包含全部关键词 */
  expectedKeywords?: string[];
  note?: string;
}

/** 一个数据集对应一个项目的真实语料快照 */
export interface EvalDataset {
  /** 评测目标项目；跑评测时检索被限定在该项目下 */
  projectId: string;
  /** 项目展示名，仅作阅读提示 */
  projectName?: string;
  /** 生成时间（ISO 字符串），手写数据集可省略 */
  generatedAt?: string;
  /** 生成时纳入的来源列表（docId + 当时的文件名），便于判断数据集是否已过期 */
  sources?: Array<{ docId: string; filename: string }>;
  cases: EvalCase[];
}

export interface EvalCaseResult {
  id: string;
  category: string;
  query: string;
  /** 命中分块在 Top-K 中的名次（1-based），未命中为 null */
  rank: number | null;
  hit: boolean;
  /** 判定所依据的方式，便于排查用例本身是否失效 */
  matchedBy: 'gold' | 'keywords' | 'coverage' | null;
  /** goldAll 用例的覆盖情况：要求的分块召回了几块 */
  coverage?: { covered: number; total: number };
  /** 本轮实际走的检索策略（取自 trace） */
  strategy?: RetrieveStrategy | null;
  /** 声明了 expectStrategy 时，实际策略是否与预期一致 */
  strategyOk?: boolean;
  /** 期望召回的文档（gold 用例才有），展示成「文件名」，取不到时退回 docId 前缀 */
  goldSource: string | null;
  topSource: string | null;
}

export interface CategoryMetrics {
  total: number;
  hitRate: number;
  /** MRR 只在「按名次判定」的用例上计算；覆盖类用例没有有意义的名次，不参与 */
  mrr: number;
  /** 参与 MRR 计算的用例数；为 0 时 mrr 无意义 */
  ranked: number;
}

export interface EvalReport {
  projectId: string;
  projectName?: string;
  dataset: string;
  topK: number;
  searchMode: string;
  hybridAlpha: number;
  rerankEnabled: boolean;
  queryRewriteEnabled: boolean;
  /** 因 gold 已不在库中而被剔除、未参与指标计算的用例数 */
  staleCases?: number;
  results: EvalCaseResult[];
  total: number;
  hitRate: number;
  mrr: number;
  byCategory: Record<string, CategoryMetrics>;
}
