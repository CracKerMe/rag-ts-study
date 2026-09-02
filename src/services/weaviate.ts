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
  const timeout = AbortSignal.timeout(config.retrieval.timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetchWithRetry(() => fetch(url, { ...init, signal }));
}

export interface UpsertRecord {
  text: string;
  /** 解析后文本的 sha256；向量库里的文档标识，原始文件名不入库 */
  docId: string;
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
    await wFetch(`${baseUrl()}/v1/schema/${className}/properties`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ name: 'docId', dataType: ['text'] }),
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
      // 文档标识 = 解析后文本的 sha256。刻意不存文件名：文件名会重名、会被改名，
      // 不能当索引主键；展示用的原始文件名由业务层（SQLite documents 表）按 docId 关联查出
      { name: 'docId', dataType: ['text'] },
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
    properties: { text: r.text, docId: r.docId, projectId: r.projectId, chunkIndex: r.chunkIndex, metadata: r.metadata, createdAt },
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

/** 读取某个项目桶中文档的完整对象与向量，供替换失败时做补偿恢复。 */
async function snapshotByDocId(docId: string, projectId: string): Promise<UpsertRecord[]> {
  const { className } = config.weaviate;
  const all: UpsertRecord[] = [];
  for (let offset = 0; ; offset += CHUNK_PAGE_SIZE) {
    const where = buildWhere(projectId, [docId]);
    const query = `{ Get { ${className} (${where} limit: ${CHUNK_PAGE_SIZE} offset: ${offset}) { text docId projectId chunkIndex metadata _additional { vector } } } }`;
    const res = await wFetch(`${baseUrl()}/v1/graphql`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ query }),
    });
    if (!res.ok) throw new Error(`[weaviate] 读取替换快照失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
    const json = (await res.json()) as { errors?: unknown; data?: { Get?: Record<string, unknown[]> } };
    if (json.errors) throw new Error(`[weaviate] 读取替换快照失败: ${JSON.stringify(json.errors)}`);
    const items = (json.data?.Get?.[className] ?? []) as Array<Record<string, unknown>>;
    for (const item of items) {
      const vector = (item._additional as { vector?: unknown })?.vector;
      if (!Array.isArray(vector)) throw new Error('[weaviate] 替换快照缺少原始向量，拒绝执行有损覆盖');
      all.push({
        text: String(item.text ?? ''),
        docId: String(item.docId ?? docId),
        projectId: String(item.projectId ?? projectId),
        chunkIndex: Number(item.chunkIndex ?? -1),
        metadata: String(item.metadata ?? ''),
        vector: vector as number[],
      });
    }
    if (items.length < CHUNK_PAGE_SIZE) break;
  }
  return all;
}

/**
 * 用补偿事务替换一份索引：任何删除/写入失败都会清理半成品并恢复替换前快照。
 * Weaviate 与 SQLite 无法共享数据库事务，但至少保证向量侧不会因一次失败永久丢掉旧版本。
 */
export async function replaceDocumentRecords(records: UpsertRecord[], previousDocId?: string): Promise<void> {
  if (records.length === 0) return;
  const { docId, projectId } = records[0]!;
  const oldIds = [...new Set([docId, previousDocId].filter((id): id is string => Boolean(id)))];
  const backups = new Map<string, UpsertRecord[]>();
  for (const id of oldIds) backups.set(id, await snapshotByDocId(id, projectId));

  try {
    await deleteByDocId(docId, projectId);
    await batchInsert(records);
    if (previousDocId && previousDocId !== docId) await deleteByDocId(previousDocId, projectId);
  } catch (err) {
    for (const id of oldIds) await deleteByDocId(id, projectId).catch(() => {});
    for (const backup of backups.values()) {
      if (backup.length > 0) await batchInsert(backup);
    }
    throw err;
  }
}

/**
 * 读路径的项目范围：默认只有本项目；开启 commonFallback 后额外带上公共库桶
 * （commonProjectId，CLI 入库与旧 Playground 首页上传的落桶），否则项目内永远检索不到
 * 这批共享文档。只作用于查询，写入与删除仍严格限定在调用方传入的 projectId。
 */
export function readScope(projectId: string): string[] {
  const { commonFallback, commonProjectId } = config.retrieval;
  if (!commonFallback || !commonProjectId || projectId === commonProjectId) return [projectId];
  return [projectId, commonProjectId];
}

/**
 * 显式选中文档时的可访问桶。COMMON_PROJECT_FALLBACK 只控制“未指定来源时是否自动搜公共库”；
 * 用户已经挂载/点选公共来源后，即使关闭 fallback，也必须能读取该来源。
 */
export function explicitSourceScope(projectId: string): string[] {
  const commonProjectId = config.retrieval.commonProjectId;
  return commonProjectId && commonProjectId !== projectId ? [projectId, commonProjectId] : [projectId];
}

function queryScope(projectId: string, docIds?: string[]): string[] {
  return docIds && docIds.length > 0 ? explicitSourceScope(projectId) : readScope(projectId);
}

/**
 * 组装 where 子句：始终按 projectId 过滤（项目间数据严格隔离），可选再按文档过滤：
 * - docIds 为 undefined：项目内不再按文档过滤（全库检索）
 * - docIds 为 []：调用方已在外层拦截（见 nearVectorSearch/hybridSearch），这里不会被调用
 * - docIds 为非空数组：单个用 Equal，多个用 Or 组合，与 projectId 条件 And 在一起
 *
 * projectIds 传多个时用 Or 组合（见 readScope），语义是"这些桶里任意一个"。
 */
function buildWhere(
  projectIds: string | string[],
  docIds?: string[],
  mode: 'chunk' | 'document_summary' = 'chunk',
): string {
  const ids = Array.isArray(projectIds) ? projectIds : [projectIds];
  const eq = (id: string) => `{ path: ["projectId"], operator: Equal, valueText: ${JSON.stringify(id)} }`;
  const projectClause = ids.length === 1 ? eq(ids[0]!) : `{ operator: Or, operands: [${ids.map(eq).join(', ')}] }`;
  const chunkClause =
    mode === 'document_summary'
      ? `{ path: ["chunkIndex"], operator: Equal, valueInt: -1 }`
      : `{ path: ["chunkIndex"], operator: GreaterThanEqual, valueInt: 0 }`;
  const clauses: string[] = [projectClause, chunkClause];
  if (docIds && docIds.length > 0) {
    // 多个文档用 ContainsAny 一次带过，不展开成 N 路 Or：项目「来源」面板默认全启用，
    // 问答链路每次都会把全部启用来源当作 docIds 传下来，展开写法的查询串按文档数线性膨胀
    // （1000 份来源就是 114KB，而 hybrid 模式下每次提问要发 4 个这样的 GraphQL 请求：
    // 原话 / 改写 各一路，每路又额外查一次 BM25 命中），服务端也得多求值一棵 N 叉 Or 树。
    const docClause =
      docIds.length === 1
        ? `{ path: ["docId"], operator: Equal, valueText: ${JSON.stringify(docIds[0])} }`
        : `{ path: ["docId"], operator: ContainsAny, valueText: ${JSON.stringify(docIds)} }`;
    clauses.push(docClause);
  }
  return `where: { operator: And, operands: [${clauses.join(', ')}] }`;
}

/**
 * 丢掉没有 docId 的历史对象：文档标识改成内容哈希之前入库的数据只有文件名字段，
 * 既关联不到文件名、也没法按 docId 预览或删除，放进召回结果只会变成一条谁都说不清
 * 出处的资料。这类残留应当整体清掉后重新入库（见 README「常见问题」）。
 */
let warnedLegacy = false;

function dropLegacy(items: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const kept = items.filter((it) => typeof it.docId === 'string' && it.docId !== '');
  if (kept.length !== items.length && !warnedLegacy) {
    warnedLegacy = true;
    console.warn(
      `[weaviate] 已忽略 ${items.length - kept.length} 条没有 docId 的历史数据（文档标识改为内容哈希前入库），请清空 class 后重新入库`,
    );
  }
  return kept;
}

/** 向量相似度检索 Top-K；传入 docIds 时只在这些文档范围内检索，空数组直接返回空结果 */
export async function nearVectorSearch(
  vector: number[],
  limit: number,
  projectId: string,
  docIds?: string[],
  signal?: AbortSignal,
  mode: 'chunk' | 'document_summary' = 'chunk',
): Promise<RetrievedChunk[]> {
  if (docIds && docIds.length === 0) return [];
  const { className } = config.weaviate;
  const where = buildWhere(queryScope(projectId, docIds), docIds, mode);
  const query = `{ Get { ${className} (nearVector: { vector: ${JSON.stringify(vector)} } limit: ${limit} ${where}) { text docId chunkIndex metadata _additional { distance } } } }`;

  const res = await wFetch(`${baseUrl()}/v1/graphql`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ query }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`[weaviate] GraphQL 查询失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }

  const json = (await res.json()) as { errors?: unknown; data?: { Get?: Record<string, unknown[]> } };
  if (json?.errors) {
    throw new Error(`[weaviate] GraphQL 错误: ${JSON.stringify(json.errors)}`);
  }

  const items = dropLegacy((json?.data?.Get?.[className] ?? []) as Array<Record<string, unknown>>);
  // filename 留空：向量库里没有文件名，由业务层按 docId 关联后回填（见 services/retrieve.ts）
  return items.map((it) => ({
    text: (it.text as string) ?? '',
    docId: (it.docId as string) ?? '',
    filename: '',
    chunkIndex: (it.chunkIndex as number) ?? -1,
    metadata: (it.metadata as string) ?? '',
    distance: ((it._additional as { distance?: number })?.distance as number) ?? Infinity,
  }));
}

/** 纯 BM25 关键词检索：仅用于识别"真正命中关键词"的分块，给 hybridSearch 的零命中降权做依据 */
async function bm25HitKeys(
  queryText: string,
  limit: number,
  projectId: string,
  docIds?: string[],
  signal?: AbortSignal,
  mode: 'chunk' | 'document_summary' = 'chunk',
): Promise<Set<string>> {
  const { className } = config.weaviate;
  const bm25 = { query: queryText, properties: ['text'] };
  const where = buildWhere(queryScope(projectId, docIds), docIds, mode);
  const query = `{ Get { ${className} (bm25: ${toGraphQLArg(bm25)} limit: ${limit} ${where}) { docId chunkIndex } } }`;

  const res = await wFetch(`${baseUrl()}/v1/graphql`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ query }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`[weaviate] GraphQL 查询失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }

  const json = (await res.json()) as { errors?: unknown; data?: { Get?: Record<string, unknown[]> } };
  if (json?.errors) {
    throw new Error(`[weaviate] GraphQL 错误: ${JSON.stringify(json.errors)}`);
  }

  const items = (json?.data?.Get?.[className] ?? []) as Array<Record<string, unknown>>;
  return new Set(items.map((it) => `${(it.docId as string) ?? ''}#${(it.chunkIndex as number) ?? -1}`));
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
  docIds?: string[],
  signal?: AbortSignal,
  mode: 'chunk' | 'document_summary' = 'chunk',
): Promise<RetrievedChunk[]> {
  if (docIds && docIds.length === 0) return [];
  const { className } = config.weaviate;
  const hybrid = {
    query: queryText,
    vector,
    alpha,
    properties: ['text'],
  };
  const where = buildWhere(queryScope(projectId, docIds), docIds, mode);
  const query = `{ Get { ${className} (hybrid: ${toGraphQLArg(hybrid)} limit: ${limit} ${where}) { text docId chunkIndex metadata _additional { score } } } }`;

  const [res, hitKeys] = await Promise.all([
    wFetch(`${baseUrl()}/v1/graphql`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ query }),
      signal,
    }),
    bm25HitKeys(queryText, Math.max(limit * 3, 30), projectId, docIds, signal, mode),
  ]);
  if (!res.ok) {
    throw new Error(`[weaviate] GraphQL 查询失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
  }

  const json = (await res.json()) as { errors?: unknown; data?: { Get?: Record<string, unknown[]> } };
  if (json?.errors) {
    throw new Error(`[weaviate] GraphQL 错误: ${JSON.stringify(json.errors)}`);
  }

  const items = dropLegacy((json?.data?.Get?.[className] ?? []) as Array<Record<string, unknown>>);
  const { bm25ZeroHitPenalty } = config.retrieval;
  const chunks = items.map((it) => {
    const docId = (it.docId as string) ?? '';
    const chunkIndex = (it.chunkIndex as number) ?? -1;
    const rawScore = Number((it._additional as { score?: string })?.score ?? 0);
    const hasKeywordHit = hitKeys.has(`${docId}#${chunkIndex}`);
    return {
      text: (it.text as string) ?? '',
      docId,
      filename: '',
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

export interface DocSummary {
  /** 文档标识（解析后文本的 sha256）；展示用的文件名由业务层按它关联查出 */
  docId: string;
  chunks: number;
  /** 最早入库时间；旧数据没有 createdAt 字段时为 null */
  createdAt: string | null;
}

/**
 * 按 docId 分组列出已入库文档（供「检索来源」面板使用），含历史无 createdAt 的数据。
 * 这里刻意不走 readScope：面板里的来源可以被删除，而 deleteByDocId 仍严格限定在本项目，
 * 列出 legacy 桶的文档只会得到一个删不掉的条目。回退仅用于检索召回。
 */
export async function listDocs(projectId: string): Promise<DocSummary[]> {
  const { className } = config.weaviate;
  const where = buildWhere(projectId, undefined, 'chunk');
  const query = `{ Aggregate { ${className} (groupBy: ["docId"] ${where}) { groupedBy { value } meta { count } createdAt { minimum } } } }`;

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
      docId: ((it.groupedBy as { value?: string })?.value as string) ?? '',
      chunks: Number((it.meta as { count?: number })?.count ?? 0),
      createdAt: ((it.createdAt as { minimum?: string | null })?.minimum as string | null) ?? null,
    }))
    .filter((s) => s.docId);
}

/** 删除某个文档在知识库中的全部分块（限定在该项目内，避免误删同一份内容在其他项目下的数据） */
export async function deleteByDocId(docId: string, projectId: string): Promise<void> {
  // Weaviate 的 batch DELETE 在 class 不存在时会返回 500（"failed to get class"），
  // 而 schema 只在服务启动时初始化。服务启动后数据卷被重建、class 被手动删除，
  // 或短暂恢复期间，都可能让重入库直接在这里失败；删除前再做一次幂等检查即可自愈。
  await ensureSchema();
  const { className } = config.weaviate;
  const body = {
    match: {
      class: className,
      where: {
        operator: 'And',
        operands: [
          { path: ['docId'], operator: 'Equal', valueText: docId },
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
  // 与 deleteByDocId 保持一致：项目删除也不能依赖进程启动时的 schema 状态。
  await ensureSchema();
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

/** 按 chunkIndex 升序列出某个文档的分块，供「来源预览」使用；默认只取前 500 块 */
export async function listChunksByDocId(
  docId: string,
  projectId: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<SourceChunkPreview[]> {
  const { className } = config.weaviate;
  const where = buildWhere(explicitSourceScope(projectId), [docId], 'chunk');
  const limit = opts.limit ?? 500;
  const offset = opts.offset ? ` offset: ${opts.offset}` : '';
  const query = `{ Get { ${className} (${where} sort: [{ path: ["chunkIndex"], order: asc }] limit: ${limit}${offset}) { text chunkIndex metadata } } }`;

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

/** 单页上限：Weaviate 默认 QUERY_MAXIMUM_RESULTS 是 10000，取 500 一页足够稳妥 */
const CHUNK_PAGE_SIZE = 500;

/**
 * 翻页取完某个文档的全部分块。评测的 gold 存活性检查必须看到完整分块集合——
 * 长文档（如几百页论文）会超过单页上限，只取第一页会把靠后的 gold 误判成「已消失」。
 */
export async function listAllChunksByDocId(docId: string, projectId: string): Promise<SourceChunkPreview[]> {
  const all: SourceChunkPreview[] = [];
  for (let offset = 0; ; offset += CHUNK_PAGE_SIZE) {
    const page = await listChunksByDocId(docId, projectId, { limit: CHUNK_PAGE_SIZE, offset });
    all.push(...page);
    if (page.length < CHUNK_PAGE_SIZE) break;
  }
  return all;
}

/**
 * 取整份文档的全部分块（含 docId 与 metadata），按 chunkIndex 升序。
 *
 * 与 listChunksByDocId 的区别：那个是给「来源预览」用的展示结构（剥掉了标题前缀、不含
 * docId/metadata），这里要的是能直接进检索链路的 RetrievedChunk——「整篇文档讲了什么」
 * 这类全局性问题不走向量召回，而是按目录挑章节，需要完整的结构信息。
 */
export async function listDocumentChunks(
  docId: string,
  projectId: string,
  signal?: AbortSignal,
): Promise<RetrievedChunk[]> {
  const { className } = config.weaviate;
  const where = buildWhere(explicitSourceScope(projectId), [docId]);
  const all: RetrievedChunk[] = [];

  for (let offset = 0; ; offset += CHUNK_PAGE_SIZE) {
    const query = `{ Get { ${className} (${where} sort: [{ path: ["chunkIndex"], order: asc }] limit: ${CHUNK_PAGE_SIZE} offset: ${offset}) { text docId chunkIndex metadata } } }`;
    const res = await wFetch(`${baseUrl()}/v1/graphql`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ query }),
      signal,
    });
    if (!res.ok) {
      throw new Error(`[weaviate] GraphQL 查询失败 (HTTP ${res.status}): ${await res.text().catch(() => '')}`);
    }
    const json = (await res.json()) as { errors?: unknown; data?: { Get?: Record<string, unknown[]> } };
    if (json?.errors) throw new Error(`[weaviate] GraphQL 错误: ${JSON.stringify(json.errors)}`);

    const items = dropLegacy((json?.data?.Get?.[className] ?? []) as Array<Record<string, unknown>>);
    for (const it of items) {
      all.push({
        text: (it.text as string) ?? '',
        docId: (it.docId as string) ?? '',
        filename: '',
        chunkIndex: (it.chunkIndex as number) ?? -1,
        metadata: (it.metadata as string) ?? '',
      });
    }
    if (items.length < CHUNK_PAGE_SIZE) break;
  }
  return all;
}
