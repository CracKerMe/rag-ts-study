import 'dotenv/config';
import { cpus } from 'node:os';

export interface Config {
  pdftotext: {
    bin: string;
    layout: boolean;
    timeoutMs: number;
  };
  ocr: {
    /** PDF 没有可提取文字层时，是否用本机 Tesseract 做图片 OCR 回退 */
    enabled: boolean;
    tesseractBin: string;
    pdftoppmBin: string;
    pdfinfoBin: string;
    /** Tesseract 语言包，例如 chi_sim+eng */
    lang: string;
    /** 正常正文页使用的 Tesseract 页模式，常见：6=单栏文本 */
    psm: string;
    /** 图文混排页使用的页模式，通常比正文模式更稳 */
    fallbackPsm: string;
    /** 表格 / 复杂排版页的页模式 */
    tablePsm: string;
    /** 图文型复杂页的“重认”最低质量阈值，小于此值就触发回退 */
    minQualityScore: number;
    /** 渲染 PDF 页面的分辨率，越高识别越准但越慢 */
    dpi: number;
    /** 质量不佳时二次 OCR 的渲染分辨率倍数 */
    recheckDpiRatio: number;
    /** 一份 PDF 最多走 OCR 兜底的页数，防止超大扫描件占满本机资源（文字层不受此限制） */
    maxPages: number;
    /** 同时 OCR 的页数上限；默认按 CPU 核数推算 */
    concurrency: number;
    timeoutMs: number;
  };
  embedding: {
    baseUrl: string;
    apiKey: string;
    model: string;
    dimensions?: number;
  };
  rerank: {
    /** 未配置 baseUrl/model 时留空即可，检索会跳过 rerank 步骤直接使用向量/混合检索的排序 */
    baseUrl: string;
    apiKey: string;
    model: string;
    enabled: boolean;
    /** rerank 前召回的候选池相对 topK 的倍数，池子太小会让精排无候选可选 */
    candidateMultiplier: number;
  };
  queryRewrite: {
    /** 默认关闭：改写要多打一次 LLM 请求，会给每次检索加一轮延迟，按需显式开启 */
    enabled: boolean;
  };
  llm: {
    baseUrl: string;
    apiKey: string;
    model: string;
    /**
     * 「快模型」：给行内续写、后台校对、一致性巡检、查询改写这类高频短任务用。
     * 它们的共同点是**跑得频繁、单次产出很短、质量要求也低一档**——用主模型跑纯属浪费，
     * 而且慢下来会直接伤交互（续写慢到用户已经继续敲下去了，那次续写就白跑了）。
     * 不配置时回退到 model，行为与分层之前完全一致。
     */
    fastModel: string;
    temperature: number;
    maxTokens: number;
  };
  weaviate: {
    host: string;
    port: number;
    scheme: string;
    apiKey: string;
    className: string;
  };
  ingest: {
    /** 全局入库解析并发上限：同时执行的 PDF/OCR/embedding 任务数，默认 2 */
    maxParallel: number;
  };
  retrieval: {
    topK: number;
    chunkSize: number;
    chunkOverlap: number;
    embedBatchSize: number;
    /** 检索模式：vector（纯向量）或 hybrid（向量 + BM25 混合） */
    searchMode: 'vector' | 'hybrid';
    /** 混合检索权重：0 = 纯 BM25，1 = 纯向量 */
    hybridAlpha: number;
    /** 命中该分块的融合分数在 BM25 侧完全零命中时，乘以此系数降权（1 = 不降权） */
    bm25ZeroHitPenalty: number;
    /** Weaviate / embedding 请求超时（毫秒）；上游卡住时避免 Agent 步骤无限期挂起 */
    timeoutMs: number;
    /** 归一化相关度（0~1）低于此值的候选分块直接剔除，不进入 LLM 上下文——
     * 向量检索总会凑够 K 个结果，弱相关的分块与其误导 LLM，不如直接丢弃 */
    minRelevance: number;
    /** 公共库项目桶：CLI 入库与旧 Playground 首页（/）上传默认都落在这里，供所有项目共享 */
    commonProjectId: string;
    /** 开启后，项目内的检索/召回除了本项目，还会回退查公共库桶（写入与删除不受影响） */
    commonFallback: boolean;
    /**
     * 开启后，检索前先拿 query 去匹配已入库文档的文件名，命中就把本次检索限定在这几份文档里。
     * 文件名不在向量库里（那是业务属性），不做这一步的话「XX报告里怎么说」这类问法只能靠正文
     * 恰好写了同样的字才碰巧命中。
     */
    filenameScope: boolean;
    /**
     * 附录类章节（Appendix / 附录 / 补充材料）分块的相关度权重。附录常占据一份文档的绝大
     * 多数分块（本项目实测：某论文 760 块里 631 块是附录），不降权会按比例挤占 topK。
     */
    appendixWeight: number;
    /** 参考文献、致谢这类结构性非内容章节的相关度权重；1 = 不降权 */
    boilerplateWeight: number;
    /**
     * 「整篇文档讲了什么 / 有哪些关键结论」这类全局性问题，改为按目录取正文时的字符预算。
     * 超出预算按章节优先级降级（摘要/引言/结论 > 其余正文 > 附录）。
     */
    globalContextMaxChars: number;
    /** 关闭后全局性问题退回普通 topK 检索（行为与本功能上线前一致） */
    globalContextEnabled: boolean;
  };
  agent: {
    /** Agent 单轮最多的「推理 + 工具」往返步数，防止死循环 */
    maxSteps: number;
    /** 单次请求随文档上传的最大块数（超出部分由 Agent 用检索工具定位） */
    maxBlocks: number;
    /** 拼进 system prompt 的历史对话轮数上限（超出的更早历史直接丢弃） */
    maxHistoryTurns: number;
    /** 上游 LLM SSE 流空闲多久（毫秒）无新数据判定为卡死 */
    llmIdleTimeoutMs: number;
  };
  sqlite: {
    /** 会话 / 文档元数据 / 长期记忆的本地存储文件路径 */
    path: string;
    /** 系统提示词里注入的最近记忆条数上限 */
    maxMemories: number;
  };
  webSearch: {
    /** Brave Search API Key（brave.com/search/api，每月 2000 次免费额度） */
    braveKey: string;
    /** Tavily API Key（tavily.com） */
    tavilyKey: string;
    /** 自建 SearXNG 的 /search 地址；留空则跳过 */
    searxngUrl: string;
    /** 允许使用无 Key 的 DuckDuckGo HTML 作最后一层公网降级 */
    duckDuckGoEnabled: boolean;
    /** 全网搜索结果的进程内缓存时间 */
    cacheTtlMs: number;
  };
}

function optional(name: string, fallback = ''): string {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? fallback : value.trim();
}

function optionalInt(name: string, fallback: number): number {
  const raw = optional(name, '');
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw new Error(`[config] 环境变量 ${name} 必须是整数，当前值: "${raw}"`);
  }
  return parsed;
}

function optionalFloat(name: string, fallback: number): number {
  const raw = optional(name, '');
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`[config] 环境变量 ${name} 必须是数字，当前值: "${raw}"`);
  }
  return parsed;
}

function optionalBool(name: string, fallback: boolean): boolean {
  const raw = optional(name, '');
  if (!raw) return fallback;
  return raw === '1' || raw.toLowerCase() === 'true';
}

export function loadConfig(): Config {
  const missing: string[] = [];
  const required = (name: string): string => {
    const value = process.env[name];
    if (value === undefined || value.trim() === '') {
      missing.push(name);
      return '';
    }
    return value.trim();
  };

  const dimsRaw = optional('EMBEDDING_DIMENSIONS', '');

  const cfg: Config = {
    pdftotext: {
      bin: optional('PDFTOTEXT_BIN', 'pdftotext'),
      layout: optionalBool('PDFTOTEXT_LAYOUT', true),
      timeoutMs: optionalInt('PDFTOTEXT_TIMEOUT_MS', 60_000),
    },
    ocr: {
      enabled: optionalBool('OCR_ENABLED', true),
      tesseractBin: optional('TESSERACT_BIN', 'tesseract'),
      pdftoppmBin: optional('OCR_PDFTOPPM_BIN', 'pdftoppm'),
      pdfinfoBin: optional('OCR_PDFINFO_BIN', 'pdfinfo'),
      lang: optional('OCR_LANG', 'chi_sim+eng'),
      psm: optional('OCR_PSM', '6'),
      fallbackPsm: optional('OCR_FALLBACK_PSM', '11'),
      tablePsm: optional('OCR_TABLE_PSM', '4'),
      minQualityScore: optionalInt('OCR_MIN_QUALITY_SCORE', 160),
      dpi: optionalInt('OCR_DPI', 250),
      recheckDpiRatio: optionalFloat('OCR_RECHECK_DPI_RATIO', 1.5),
      maxPages: optionalInt('OCR_MAX_PAGES', 200),
      // OCR 是 CPU 密集的，留一核给主进程；旧实现固定 4 路，在多核机器上白白闲置
      concurrency: optionalInt('OCR_CONCURRENCY', Math.max(2, Math.min(8, cpus().length - 1))),
      timeoutMs: optionalInt('OCR_TIMEOUT_MS', 600_000),
    },
    embedding: {
      baseUrl: required('EMBEDDING_BASE_URL'),
      apiKey: optional('EMBEDDING_API_KEY'),
      model: required('EMBEDDING_MODEL'),
      dimensions: dimsRaw ? optionalInt('EMBEDDING_DIMENSIONS', 0) : undefined,
    },
    rerank: (() => {
      const baseUrl = optional('RERANK_BASE_URL');
      const model = optional('RERANK_MODEL');
      return {
        baseUrl,
        apiKey: optional('RERANK_API_KEY'),
        model,
        // 可选特性：不像 embedding/llm 那样必填，留空即视为未开启
        enabled: Boolean(baseUrl && model),
        candidateMultiplier: optionalInt('RERANK_CANDIDATE_MULTIPLIER', 8),
      };
    })(),
    queryRewrite: {
      enabled: optionalBool('QUERY_REWRITE_ENABLED', false),
    },
    llm: {
      baseUrl: required('LLM_BASE_URL'),
      apiKey: optional('LLM_API_KEY'),
      model: required('LLM_MODEL'),
      fastModel: optional('LLM_FAST_MODEL') || required('LLM_MODEL'),
      temperature: optionalFloat('LLM_TEMPERATURE', 0.3),
      maxTokens: optionalInt('LLM_MAX_TOKENS', 2048),
    },
    weaviate: {
      host: optional('WEAVIATE_HOST', 'localhost'),
      port: optionalInt('WEAVIATE_PORT', 8080),
      scheme: optional('WEAVIATE_SCHEME', 'http'),
      apiKey: optional('WEAVIATE_API_KEY'),
      className: optional('WEAVIATE_CLASS', 'Document'),
    },
    ingest: {
      maxParallel: optionalInt('INGEST_PARSE_QUEUE_MAX', 2),
    },
    retrieval: {
      topK: optionalInt('TOP_K', 5),
      chunkSize: optionalInt('CHUNK_SIZE', 800),
      chunkOverlap: optionalInt('CHUNK_OVERLAP', 100),
      embedBatchSize: optionalInt('EMBED_BATCH_SIZE', 64),
      searchMode: optional('SEARCH_MODE', 'vector') === 'hybrid' ? 'hybrid' : 'vector',
      hybridAlpha: optionalFloat('HYBRID_ALPHA', 0.5),
      bm25ZeroHitPenalty: optionalFloat('HYBRID_BM25_ZERO_HIT_PENALTY', 0.1),
      timeoutMs: optionalInt('RETRIEVAL_TIMEOUT_MS', 20_000),
      minRelevance: optionalFloat('MIN_RELEVANCE', 0.05),
      // COMMON_PROJECT_ID 为新名字，LEGACY_PROJECT_ID 保留为旧环境变量别名
      commonProjectId: optional('COMMON_PROJECT_ID', optional('LEGACY_PROJECT_ID', 'common')),
      commonFallback: optionalBool('COMMON_PROJECT_FALLBACK', optionalBool('LEGACY_PROJECT_FALLBACK', true)),
      filenameScope: optionalBool('FILENAME_SCOPE', true),
      appendixWeight: optionalFloat('SECTION_APPENDIX_WEIGHT', 0.6),
      boilerplateWeight: optionalFloat('SECTION_BOILERPLATE_WEIGHT', 0.15),
      globalContextMaxChars: optionalInt('GLOBAL_CONTEXT_MAX_CHARS', 40_000),
      globalContextEnabled: optionalBool('GLOBAL_CONTEXT_ENABLED', true),
    },
    agent: {
      maxSteps: optionalInt('AGENT_MAX_STEPS', 8),
      maxBlocks: optionalInt('AGENT_MAX_BLOCKS', 800),
      maxHistoryTurns: optionalInt('AGENT_MAX_HISTORY_TURNS', 6),
      llmIdleTimeoutMs: optionalInt('AGENT_LLM_IDLE_TIMEOUT_MS', 45_000),
    },
    sqlite: {
      path: optional('SQLITE_PATH', './data/app.db'),
      maxMemories: optionalInt('MEMORY_MAX_INJECT', 8),
    },
    webSearch: {
      braveKey: optional('BRAVE_API_KEY'),
      tavilyKey: optional('TAVILY_API_KEY'),
      searxngUrl: optional('SEARXNG_URL'),
      duckDuckGoEnabled: optionalBool('DUCKDUCKGO_SEARCH_ENABLED', true),
      cacheTtlMs: optionalInt('WEB_SEARCH_CACHE_TTL_MS', 10 * 60_000),
    },
  };

  const invalid: string[] = [];
  const positive = (name: string, value: number) => {
    if (!Number.isFinite(value) || value <= 0) invalid.push(`${name} 必须大于 0（当前 ${value}）`);
  };
  const nonnegative = (name: string, value: number) => {
    if (!Number.isFinite(value) || value < 0) invalid.push(`${name} 不能小于 0（当前 ${value}）`);
  };
  const allowedPsm = new Set(['3', '4', '5', '6', '11', '12', '13', 'auto']);
  if (!allowedPsm.has(cfg.ocr.psm)) invalid.push(`OCR_PSM 必须是 3/4/5/6/11/12/13/auto 之一（当前 ${cfg.ocr.psm}）`);
  if (!allowedPsm.has(cfg.ocr.fallbackPsm)) invalid.push(`OCR_FALLBACK_PSM 必须是 3/4/5/6/11/12/13/auto 之一（当前 ${cfg.ocr.fallbackPsm}）`);
  if (!allowedPsm.has(cfg.ocr.tablePsm)) invalid.push(`OCR_TABLE_PSM 必须是 3/4/5/6/11/12/13/auto 之一（当前 ${cfg.ocr.tablePsm}）`);
  positive('PDFTOTEXT_TIMEOUT_MS', cfg.pdftotext.timeoutMs);
  positive('OCR_DPI', cfg.ocr.dpi);
  positive('OCR_MIN_QUALITY_SCORE', cfg.ocr.minQualityScore);
  if (cfg.ocr.recheckDpiRatio <= 1) invalid.push(`OCR_RECHECK_DPI_RATIO 必须大于 1（当前 ${cfg.ocr.recheckDpiRatio}）`);
  positive('OCR_MAX_PAGES', cfg.ocr.maxPages);
  positive('OCR_CONCURRENCY', cfg.ocr.concurrency);
  positive('OCR_TIMEOUT_MS', cfg.ocr.timeoutMs);
  positive('INGEST_PARSE_QUEUE_MAX', cfg.ingest.maxParallel);
  if (cfg.embedding.dimensions !== undefined) positive('EMBEDDING_DIMENSIONS', cfg.embedding.dimensions);
  positive('LLM_MAX_TOKENS', cfg.llm.maxTokens);
  positive('WEAVIATE_PORT', cfg.weaviate.port);
  positive('CHUNK_SIZE', cfg.retrieval.chunkSize);
  positive('EMBED_BATCH_SIZE', cfg.retrieval.embedBatchSize);
  positive('TOP_K', cfg.retrieval.topK);
  positive('RETRIEVAL_TIMEOUT_MS', cfg.retrieval.timeoutMs);
  positive('GLOBAL_CONTEXT_MAX_CHARS', cfg.retrieval.globalContextMaxChars);
  positive('RERANK_CANDIDATE_MULTIPLIER', cfg.rerank.candidateMultiplier);
  positive('AGENT_MAX_STEPS', cfg.agent.maxSteps);
  positive('AGENT_MAX_BLOCKS', cfg.agent.maxBlocks);
  positive('AGENT_MAX_HISTORY_TURNS', cfg.agent.maxHistoryTurns);
  positive('AGENT_LLM_IDLE_TIMEOUT_MS', cfg.agent.llmIdleTimeoutMs);
  nonnegative('MEMORY_MAX_INJECT', cfg.sqlite.maxMemories);
  nonnegative('WEB_SEARCH_CACHE_TTL_MS', cfg.webSearch.cacheTtlMs);
  if (cfg.retrieval.chunkOverlap < 0 || cfg.retrieval.chunkOverlap >= cfg.retrieval.chunkSize) {
    invalid.push(`CHUNK_OVERLAP 必须满足 0 <= overlap < CHUNK_SIZE（当前 ${cfg.retrieval.chunkOverlap}/${cfg.retrieval.chunkSize}）`);
  }
  if (cfg.retrieval.hybridAlpha < 0 || cfg.retrieval.hybridAlpha > 1) invalid.push('HYBRID_ALPHA 必须在 0~1 之间');
  if (cfg.retrieval.bm25ZeroHitPenalty < 0 || cfg.retrieval.bm25ZeroHitPenalty > 1) invalid.push('HYBRID_BM25_ZERO_HIT_PENALTY 必须在 0~1 之间');
  if (cfg.retrieval.minRelevance < 0 || cfg.retrieval.minRelevance > 1) invalid.push('MIN_RELEVANCE 必须在 0~1 之间');
  if (cfg.retrieval.appendixWeight < 0 || cfg.retrieval.appendixWeight > 1) invalid.push('SECTION_APPENDIX_WEIGHT 必须在 0~1 之间');
  if (cfg.retrieval.boilerplateWeight < 0 || cfg.retrieval.boilerplateWeight > 1) {
    invalid.push('SECTION_BOILERPLATE_WEIGHT 必须在 0~1 之间');
  }

  if (missing.length > 0) {
    throw new Error(
      `[config] 缺少必需的环境变量：\n  - ${missing.join('\n  - ')}\n\n请先复制 .env.example 为 .env 并填写对应配置。`,
    );
  }
  if (invalid.length > 0) throw new Error(`[config] 检索配置无效：\n  - ${invalid.join('\n  - ')}`);
  return cfg;
}

export const config = loadConfig();
