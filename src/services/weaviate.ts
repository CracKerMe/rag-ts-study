import { config } from '../config.js';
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

export interface UpsertRecord {
  text: string;
  source: string;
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

  const check = await fetch(`${baseUrl()}/v1/schema/${className}`, { headers: headers() });
  if (check.status === 200) return;
  if (check.status !== 404) {
    throw new Error(`[weaviate] 检查 schema 失败 (HTTP ${check.status}): ${await check.text().catch(() => '')}`);
  }

  const body = {
    class: className,
    vectorizer: 'none',
    vectorIndexConfig: { distance: 'cosine' },
    properties: [
      { name: 'text', dataType: ['text'] },
      { name: 'source', dataType: ['text'] },
      { name: 'chunkIndex', dataType: ['int'] },
      { name: 'metadata', dataType: ['text'] },
    ],
  };

  const create = await fetch(`${baseUrl()}/v1/schema`, {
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

  const objects = records.map((r) => ({
    class: className,
    properties: { text: r.text, source: r.source, chunkIndex: r.chunkIndex, metadata: r.metadata },
    vector: r.vector,
  }));

  const res = await fetch(`${baseUrl()}/v1/batch/objects`, {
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

/** 向量相似度检索 Top-K */
export async function nearVectorSearch(vector: number[], limit: number): Promise<RetrievedChunk[]> {
  const { className } = config.weaviate;
  const query = `{ Get { ${className} (nearVector: { vector: ${JSON.stringify(vector)} } limit: ${limit}) { text source chunkIndex metadata _additional { distance } } } }`;

  const res = await fetch(`${baseUrl()}/v1/graphql`, {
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

/** 混合检索 Top-K：向量检索 + BM25 关键词检索融合（alpha: 0=纯BM25，1=纯向量） */
export async function hybridSearch(
  queryText: string,
  vector: number[],
  limit: number,
  alpha: number,
): Promise<RetrievedChunk[]> {
  const { className } = config.weaviate;
  const hybrid = {
    query: queryText,
    vector,
    alpha,
    properties: ['text'],
  };
  const query = `{ Get { ${className} (hybrid: ${toGraphQLArg(hybrid)} limit: ${limit}) { text source chunkIndex metadata _additional { score } } } }`;

  const res = await fetch(`${baseUrl()}/v1/graphql`, {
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
    score: Number((it._additional as { score?: string })?.score ?? 0),
  }));
}

/** 将简单对象序列化为 GraphQL 参数字面量（key 不加引号，字符串值加引号） */
function toGraphQLArg(obj: Record<string, unknown>): string {
  const parts = Object.entries(obj).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return `{ ${parts.join(', ')} }`;
}
