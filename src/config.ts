import 'dotenv/config';

export interface Config {
  pdftotext: {
    bin: string;
    layout: boolean;
    timeoutMs: number;
  };
  embedding: {
    baseUrl: string;
    apiKey: string;
    model: string;
    dimensions?: number;
  };
  llm: {
    baseUrl: string;
    apiKey: string;
    model: string;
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
}

function optional(name: string, fallback = ''): string {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? fallback : value.trim();
}

function optionalInt(name: string, fallback: number): number {
  const raw = optional(name, '');
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`[config] 环境变量 ${name} 必须是整数，当前值: "${raw}"`);
  }
  return parsed;
}

function optionalFloat(name: string, fallback: number): number {
  const raw = optional(name, '');
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  if (Number.isNaN(parsed)) {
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
    embedding: {
      baseUrl: required('EMBEDDING_BASE_URL'),
      apiKey: optional('EMBEDDING_API_KEY'),
      model: required('EMBEDDING_MODEL'),
      dimensions: dimsRaw ? optionalInt('EMBEDDING_DIMENSIONS', 0) : undefined,
    },
    llm: {
      baseUrl: required('LLM_BASE_URL'),
      apiKey: optional('LLM_API_KEY'),
      model: required('LLM_MODEL'),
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
    retrieval: {
      topK: optionalInt('TOP_K', 5),
      chunkSize: optionalInt('CHUNK_SIZE', 800),
      chunkOverlap: optionalInt('CHUNK_OVERLAP', 100),
      embedBatchSize: optionalInt('EMBED_BATCH_SIZE', 64),
      searchMode: optional('SEARCH_MODE', 'vector') === 'hybrid' ? 'hybrid' : 'vector',
      hybridAlpha: optionalFloat('HYBRID_ALPHA', 0.5),
      bm25ZeroHitPenalty: optionalFloat('HYBRID_BM25_ZERO_HIT_PENALTY', 0.1),
      timeoutMs: optionalInt('RETRIEVAL_TIMEOUT_MS', 20_000),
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
  };

  if (missing.length > 0) {
    throw new Error(
      `[config] 缺少必需的环境变量：\n  - ${missing.join('\n  - ')}\n\n请先复制 .env.example 为 .env 并填写对应配置。`,
    );
  }
  return cfg;
}

export const config = loadConfig();
