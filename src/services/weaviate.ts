import { config } from '../config.js';
import { fetchWithRetry } from '../http.js';
import type { RetrievedChunk } from '../types.js';

function baseUrl(): string {
  const { scheme, host, port } = config.weaviate;
  return `${scheme}://${host}:${port}`;
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.weaviate.apiKey) h.Authorization = `Bearer ${config.weaviate.apiKey}`;
  return h;
}

/**
 * 所有业务查询都经过这里：统一加超时 + 建连阶段重试，避免 Weaviate 卡住时
 * agent 步骤/检索请求无限期挂起、SSE 连接上零字节干等。
 * `waitForReady` 是例外——它本来就是"轮询直到就绪"的设计，不需要再套一层重试。
 */
function wFetch(url: string, init: RequestInit): Promise<Response> {
  return fetchWithRetry(() => fetch(url, { ...init, signal: AbortSignal.timeout(config.retrieval.timeoutMs) }));
}

export interface UpsertRecord {
  text: string;
  source: string;
  projectId: string;
  chunkIndex: number;
  metadata: string;
  vector: number[];
}

/** 轮询等待 Weaviate 就绪（默认 60s） */
export async function waitForReady(timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  const url = `${baseUrl()}/v1/.well-known/ready`;
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { headers: headers() });
      if (res.ok) return;
    } catch {
      /* 尚未就绪，继续等待 */
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`[weaviate] 服务在 ${timeoutMs}ms 内未就绪，请确认已执行 docker compose up -d`);
}

/** 幂等创建 class（向量由外部提供，vectorizer 设为 none） */
export async function ensureSchema(): Promise<void> {
  const { className } = config.weaviate;

  const check = await wFetch(`${baseUrl()}/v1/schema/${className}`, { headers: headers() });
  if (check.status === 200) {
    // class 已存在（可能是旧版本 schema），幂等补上新增属性；已存在时 Weaviate 会返回 422，直接忽略
    await wFetch(`${baseUrl()}/v1/schema/${className}/properties`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ name: 'createdAt', dataType: ['date'] }),
    }).catch(() => {});
    await wFetch(`${baseUrl()}/v1/schema/${className}/properties`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ name: 'projectId', dataType: ['text'] }),
    }).catch(() => {});
    return;
  }
  if (check.status !== 404) {
    throw new Error(`[weaviate] 检查 schema 失败 (HTTP ${check.status}): ${await check.text().catch(() => '')}`);
  }

  const body = {
    class: className,
    vectorizer: 'none',
    vectorIndexConfig: { distance: 'cosine' },
    properties: [
      // gse_ch：内置中文分词器，按词切分。trigram 对 2 字词（如"污水"）切不出有效 trigram 会导致完全召回不到，
      // 故换成真正的中文分词（依赖 docker-compose.yml 里的 ENABLE_TOKENIZER_GSE_CH + 词典路径符号链接）
      { name: 'text', dataType: ['text'], tokenization: 'gse_ch' },
      { name: 'source', dataType: ['text'] },
      { name: 'projectId', dataType: ['text'] },
      { name: 'chunkIndex', dataType: ['int'] },
      { name: 'metadata', dataType: ['text'] },
      { name: 'createdAt', dataType: ['date'] },
    ],
  };

  const create = await wFetch(`${baseUrl()}/v1/schema`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
  });
  if (!create.ok) {
    throw new Error(`[weaviate] 创建 schema 失败 (HTTP ${create.status}): ${await create.text().catch(() => '')}`);
  }
}

/** 批量写入对象（带向量） */
export async function batchInsert(records: UpsertRecord[]): Promise<void> {
  if (records.length === 0) return;
  const { className } = config.weaviate;
  const createdAt = new Date().toISOString();

  const objects = records.map((r) => ({
    class: className,
    properties: { text: r.text, source: r.source, projectId: r.projectId, chunkIndex: r.chunkIndex, metadata: r.metadata, createdAt },
    vector: r.vector,
  }));

  const res = await wFetch(`${baseUrl()}/v1/batch/objects`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ objects }),
  });
  if (!res.ok) {
    throw new Error(`[weaviate] 批量写入失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }

  const json = (await res.json()) as unknown;
  const arr = Array.isArray(json) ? json : ((json as { objects?: unknown[] })?.objects ?? []);
  const errors = (arr as Array<{ result?: { errors?: { error?: unknown[] } } }>).filter(
    (o) => Array.isArray(o?.result?.errors?.error) && (o.result.errors.error?.length ?? 0) > 0,
  );
  if (errors.length > 0) {
    throw new Error(`[weaviate] ${errors.length} 条对象写入失败: ${JSON.stringify(errors).slice(0, 1000)}`);
  }
}

/**
 * 组装 where 子句：始终按 projectId 过滤（项目间数据严格隔离），可选再按来源过滤：
 * - sources 为 undefined：项目内不再按来源过滤（全库检索）
 * - sources 为 []：调用方已在外层拦截（见 nearVectorSearch/hybridSearch），这里不会被调用
 * - sources 为非空数组：单个来源用 Equal，多个用 Or 组合，与 projectId 条件 And 在一起
 */
function buildWhere(projectId: string, sources?: string[]): string {
  const projectClause = `{ path: ["projectId"], operator: Equal, valueText: ${JSON.stringify(projectId)} }`;
  if (!sources || sources.length === 0) {
    return `where: ${projectClause}`;
  }
  const sourceClause =
    sources.length === 1
      ? `{ path: ["source"], operator: Equal, valueText: ${JSON.stringify(sources[0])} }`
      : `{ operator: Or, operands: [${sources.map((s) => `{ path: ["source"], operator: Equal, valueText: ${JSON.stringify(s)} }`).join(', ')}] }`;
  return `where: { operator: And, operands: [${projectClause}, ${sourceClause}] }`;
}

/** 向量相似度检索 Top-K；传入 sources 时只在这些来源范围内检索，空数组直接返回空结果 */
export async function nearVectorSearch(vector: number[], limit: number, projectId: string, sources?: string[]): Promise<RetrievedChunk[]> {
  if (sources && sources.length === 0) return [];
  const { className } = config.weaviate;
  const where = buildWhere(projectId, sources);
  const query = `{ Get { ${className} (nearVector: { vector: ${JSON.stringify(vector)} } limit: ${limit} ${where}) { text source chunkIndex metadata _additional { distance } } } }`;

  const res = await wFetch(`${baseUrl()}/v1/graphql`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ query }),
  });
  if (!res.ok) {
    throw new Error(`[weaviate] GraphQL 查询失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }

  const json = (await res.json()) as { errors?: unknown; data?: { Get?: Record<string, unknown[]> } };
  if (json?.errors) {
    throw new Error(`[weaviate] GraphQL 错误: ${JSON.stringify(json.errors)}`);
  }

  const items = (json?.data?.Get?.[className] ?? []) as Array<Record<string, unknown>>;
  return items.map((it) => ({
    text: (it.text as string) ?? '',
    source: (it.source as string) ?? '',
    chunkIndex: (it.chunkIndex as number) ?? -1,
    metadata: (it.metadata as string) ?? '',
    distance: ((it._additional as { distance?: number })?.distance as number) ?? Infinity,
  }));
}

/** 纯 BM25 关键词检索：仅用于识别"真正命中关键词"的分块，给 hybridSearch 的零命中降权做依据 */
async function bm25HitKeys(queryText: string, limit: number, projectId: string, sources?: string[]): Promise<Set<string>> {
  const { className } = config.weaviate;
  const bm25 = { query: queryText, properties: ['text'] };
  const where = buildWhere(projectId, sources);
  const query = `{ Get { ${className} (bm25: ${toGraphQLArg(bm25)} limit: ${limit} ${where}) { source chunkIndex } } }`;

  const res = await wFetch(`${baseUrl()}/v1/graphql`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ query }),
  });
  if (!res.ok) {
    throw new Error(`[weaviate] GraphQL 查询失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }

  const json = (await res.json()) as { errors?: unknown; data?: { Get?: Record<string, unknown[]> } };
  if (json?.errors) {
    throw new Error(`[weaviate] GraphQL 错误: ${JSON.stringify(json.errors)}`);
  }

  const items = (json?.data?.Get?.[className] ?? []) as Array<Record<string, unknown>>;
  return new Set(items.map((it) => `${(it.source as string) ?? ''}#${(it.chunkIndex as number) ?? -1}`));
}

/**
 * 混合检索 Top-K：向量检索 + BM25 关键词检索融合（alpha: 0=纯BM25，1=纯向量）。
 * Weaviate 的融合分数是在本次结果集内做归一化排名得出的，即便某个分块在 BM25 侧完全零命中
 * （纯靠向量语义"蹭"上来的弱相关结果），仍可能因为向量相似度较高而获得不低的融合分——
 * 因此额外用一次纯 BM25 查询确认真实关键词命中范围，对零命中的分块做降权，避免弱相关的
 * 向量匹配排到真正关键词命中的结果前面。
 */
export async function hybridSearch(
  queryText: string,
  vector: number[],
  limit: number,
  alpha: number,
  projectId: string,
  sources?: string[],
): Promise<RetrievedChunk[]> {
  if (sources && sources.length === 0) return [];
  const { className } = config.weaviate;
  const hybrid = {
    query: queryText,
    vector,
    alpha,
    properties: ['text'],
  };
  const where = buildWhere(projectId, sources);
  const query = `{ Get { ${className} (hybrid: ${toGraphQLArg(hybrid)} limit: ${limit} ${where}) { text source chunkIndex metadata _additional { score } } } }`;

  const [res, hitKeys] = await Promise.all([
    wFetch(`${baseUrl()}/v1/graphql`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ query }),
    }),
    bm25HitKeys(queryText, Math.max(limit * 3, 30), projectId, sources),
  ]);
  if (!res.ok) {
    throw new Error(`[weaviate] GraphQL 查询失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }

  const json = (await res.json()) as { errors?: unknown; data?: { Get?: Record<string, unknown[]> } };
  if (json?.errors) {
    throw new Error(`[weaviate] GraphQL 错误: ${JSON.stringify(json.errors)}`);
  }

  const items = (json?.data?.Get?.[className] ?? []) as Array<Record<string, unknown>>;
  const { bm25ZeroHitPenalty } = config.retrieval;
  const chunks = items.map((it) => {
    const source = (it.source as string) ?? '';
    const chunkIndex = (it.chunkIndex as number) ?? -1;
    const rawScore = Number((it._additional as { score?: string })?.score ?? 0);
    const hasKeywordHit = hitKeys.has(`${source}#${chunkIndex}`);
    return {
      text: (it.text as string) ?? '',
      source,
      chunkIndex,
      metadata: (it.metadata as string) ?? '',
      score: hasKeywordHit ? rawScore : rawScore * bm25ZeroHitPenalty,
    };
  });
  return chunks.sort((a, b) => b.score - a.score);
}

/** 将简单对象序列化为 GraphQL 参数字面量（key 不加引号，字符串值加引号） */
function toGraphQLArg(obj: Record<string, unknown>): string {
  const parts = Object.entries(obj).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `{ ${parts.join(', ')} }`;
}

export interface SourceSummary {
  source: string;
  chunks: number;
  /** 最早入库时间；旧数据没有 createdAt 字段时为 null */
  createdAt: string | null;
}

/** 按 source 分组列出已入库文档（供「检索来源」面板使用），含历史无 createdAt 的数据 */
export async function listSources(projectId: string): Promise<SourceSummary[]> {
  const { className } = config.weaviate;
  const where = buildWhere(projectId);
  const query = `{ Aggregate { ${className} (groupBy: ["source"] ${where}) { groupedBy { value } meta { count } createdAt { minimum } } } }`;

  const res = await wFetch(`${baseUrl()}/v1/graphql`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ query }),
  });
  if (!res.ok) {
    throw new Error(`[weaviate] GraphQL 查询失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }

  const json = (await res.json()) as { errors?: unknown; data?: { Aggregate?: Record<string, unknown[]> } };
  if (json?.errors) {
    throw new Error(`[weaviate] GraphQL 错误: ${JSON.stringify(json.errors)}`);
  }

  const items = (json?.data?.Aggregate?.[className] ?? []) as Array<Record<string, unknown>>;
  return items
    .map((it) => ({
      source: ((it.groupedBy as { value?: string })?.value as string) ?? '',
      chunks: Number((it.meta as { count?: number })?.count ?? 0),
      createdAt: ((it.createdAt as { minimum?: string | null })?.minimum as string | null) ?? null,
    }))
    .filter((s) => s.source);
}

/** 删除某个来源在知识库中的全部分块（限定在该项目内，避免误删同名文件在其他项目下的数据） */
export async function deleteBySource(source: string, projectId: string): Promise<void> {
  const { className } = config.weaviate;
  const body = {
    match: {
      class: className,
      where: {
        operator: 'And',
        operands: [
          { path: ['source'], operator: 'Equal', valueText: source },
          { path: ['projectId'], operator: 'Equal', valueText: projectId },
        ],
      },
    },
  };
  const res = await wFetch(`${baseUrl()}/v1/batch/objects`, {
    method: 'DELETE',
    headers: headers(),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`[weaviate] 删除来源失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }
}

/** 删除某个项目在知识库中的全部数据，供删除项目时级联清理 */
export async function deleteByProject(projectId: string): Promise<void> {
  const { className } = config.weaviate;
  const body = {
    match: {
      class: className,
      where: { path: ['projectId'], operator: 'Equal', valueText: projectId },
    },
  };
  const res = await wFetch(`${baseUrl()}/v1/batch/objects`, {
    method: 'DELETE',
    headers: headers(),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`[weaviate] 删除项目数据失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }
}

export interface SourceChunkPreview {
  chunkIndex: number;
  /** 该 chunk 所属的 Markdown 标题；无标题时为空串 */
  heading: string;
  text: string;
}

/** 按 chunkIndex 升序列出某个来源的全部分块，供「来源预览」使用 */
export async function listChunksBySource(source: string, projectId: string): Promise<SourceChunkPreview[]> {
  const { className } = config.weaviate;
  const where = buildWhere(projectId, [source]);
  const query = `{ Get { ${className} (${where} sort: [{ path: ["chunkIndex"], order: asc }] limit: 500) { text chunkIndex metadata } } }`;

  const res = await wFetch(`${baseUrl()}/v1/graphql`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ query }),
  });
  if (!res.ok) {
    throw new Error(`[weaviate] GraphQL 查询失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }

  const json = (await res.json()) as { errors?: unknown; data?: { Get?: Record<string, unknown[]> } };
  if (json?.errors) {
    throw new Error(`[weaviate] GraphQL 错误: ${JSON.stringify(json.errors)}`);
  }

  const items = (json?.data?.Get?.[className] ?? []) as Array<Record<string, unknown>>;
  return items.map((it) => {
    const text = (it.text as string) ?? '';
    let heading = '';
    try {
      heading = (JSON.parse((it.metadata as string) ?? '{}') as { heading?: string }).heading ?? '';
    } catch {
      /* metadata 不是合法 JSON 时按无标题处理 */
    }
    // chunkMarkdown 写入时把 text 存成 `${heading}\n${piece}`（见 src/chunker.ts），这里剥掉重复的标题前缀
    const prefix = heading ? `${heading}\n` : '';
    const body = prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text;
    return { chunkIndex: (it.chunkIndex as number) ?? -1, heading, text: body };
  });
}
