import type { SourceDoc, SourceHit } from "@/types/agent";

export interface IngestResult {
  /** 入库文档的标识（解析后文本的 sha256） */
  docId: string;
  /** 本次上传的文件名 */
  filename: string;
  chunks: number;
  /** 内容与库里已有文档一致，本次未重复入库；chunks 是已有的分块数 */
  skipped?: boolean;
  /** 命中的已有文档的文件名（可能与本次上传的文件名不同） */
  duplicateOf?: string;
}

export interface PreviewChunk {
  chunkIndex: number;
  heading: string;
  text: string;
}

export interface PreviewChunkPage {
  docId: string;
  filename: string;
  chunks: PreviewChunk[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

export async function fetchSources(projectId: string): Promise<SourceDoc[]> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sources`,
  );
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    sources?: SourceDoc[];
  };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.sources ?? [];
}

/** 上传文件入库到知识库（不改动正文，区别于 features/editor/api 里「导入文档替换正文」的 upload） */
export async function ingestSource(
  projectId: string,
  file: File,
): Promise<IngestResult> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/ingest`,
    { method: "POST", body: form },
  );
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    docId?: string;
    filename?: string;
    chunks?: number;
    skipped?: boolean;
    duplicateOf?: string;
  };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return {
    docId: data.docId ?? "",
    filename: data.filename ?? file.name,
    chunks: data.chunks ?? 0,
    skipped: data.skipped,
    duplicateOf: data.duplicateOf,
  };
}

export async function deleteSource(
  projectId: string,
  docId: string,
): Promise<void> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sources/${encodeURIComponent(docId)}`,
    { method: "DELETE" },
  );
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
}

export async function setSourceEnabled(
  projectId: string,
  docId: string,
  enabled: boolean,
): Promise<void> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sources/${encodeURIComponent(docId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    },
  );
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
}

export async function attachSources(
  projectId: string,
  docIds: string[],
): Promise<void> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sources/attach`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ docIds }),
    },
  );
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
}

export async function searchSources(
  projectId: string,
  query: string,
): Promise<SourceHit[]> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sources/search`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    },
  );
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    results?: SourceHit[];
  };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.results ?? [];
}

export async function fetchSourceChunks(
  projectId: string,
  docId: string,
  page = 1,
  pageSize = 50,
): Promise<PreviewChunkPage> {
  const url = new URL(
    `/api/projects/${encodeURIComponent(projectId)}/sources/${encodeURIComponent(docId)}/chunks`,
    window.location.origin,
  );
  url.searchParams.set("page", String(page));
  url.searchParams.set("pageSize", String(pageSize));

  const res = await fetch(url.toString());
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    docId?: string;
    filename?: string;
    chunks?: PreviewChunk[];
    page?: number;
    pageSize?: number;
    total?: number;
    totalPages?: number;
    hasMore?: boolean;
  };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  const total = Number(data.total ?? data.chunks?.length ?? 0) || 0;
  const resolvedPageSize = Number(data.pageSize ?? pageSize) || pageSize;
  return {
    docId: data.docId ?? docId,
    filename: data.filename ?? "",
    chunks: data.chunks ?? [],
    page: Number(data.page ?? page) || page,
    pageSize: resolvedPageSize,
    total,
    totalPages: Number(data.totalPages ?? Math.max(1, Math.ceil(total / Math.max(resolvedPageSize, 1)))) || 1,
    hasMore: data.hasMore ?? false,
  };
}

/** 全网检索的一条候选网页（尚未入库，勾选后才抓取） */
export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
}

/** 后端可用的搜索引擎；翻页时要把首页命中的这个原样带回去 */
export type WebSearchProvider = "tavily" | "brave" | "searxng" | "duckduckgo";

export interface WebSearchResult {
  results: WebSearchHit[];
  provider: WebSearchProvider | null;
  degraded: boolean;
  cached: boolean;
  failures: string[];
  /** 本页结果在整体序列中的起始下标 */
  offset: number;
  /** 是否还能继续「加载更多」 */
  hasMore: boolean;
  /** 公网引擎无结果/不可用时的本地 RAG 兜底结果 */
  localResults?: SourceHit[];
  message?: string;
}

/** 后端是否有可用的搜索 provider；默认包括无 Key 的 DuckDuckGo */
export async function fetchWebSearchEnabled(): Promise<boolean> {
  const res = await fetch("/api/capabilities");
  if (!res.ok) return false;
  const data = (await res.json().catch(() => ({}))) as { webSearch?: boolean };
  return data.webSearch === true;
}

/** 支持的文件类型过滤 */
export type FiletypeFilter =
  | "pdf"
  | "doc"
  | "docx"
  | "ppt"
  | "pptx"
  | "xls"
  | "xlsx"
  | "txt"
  | "md"
  | "csv"
  | "json"
  | "xml"
  | "html";

export async function searchWeb(
  projectId: string,
  query: string,
  limit = 20,
  offset = 0,
  filetype?: FiletypeFilter,
  /** 翻页时钉住的引擎（首页结果里的 provider）；换引擎会让 offset 错位 */
  provider?: WebSearchProvider | null,
): Promise<WebSearchResult> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sources/web-search`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, limit, offset, filetype, provider }),
    },
  );
  const data = (await res
    .json()
    .catch(() => ({}))) as Partial<WebSearchResult> & { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return {
    results: data.results ?? [],
    provider: data.provider ?? null,
    degraded: data.degraded ?? false,
    cached: data.cached ?? false,
    failures: data.failures ?? [],
    offset: data.offset ?? offset,
    hasMore: data.hasMore ?? false,
    localResults: data.localResults,
    message: data.message,
  };
}

/** 抓取单个网页正文并入库到当前项目，返回结构与本地上传入库一致 */
export async function ingestWebSource(
  projectId: string,
  url: string,
): Promise<IngestResult> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/sources/web-ingest`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    },
  );
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    docId?: string;
    filename?: string;
    chunks?: number;
    skipped?: boolean;
    duplicateOf?: string;
  };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return {
    docId: data.docId ?? "",
    filename: data.filename ?? url,
    chunks: data.chunks ?? 0,
    skipped: data.skipped,
    duplicateOf: data.duplicateOf,
  };
}

/**
 * 把一轮问答的结论沉淀回知识库。
 *
 * 复用的是与上传文档完全相同的入库管线（解析 -> 分块 -> embedding -> Weaviate），
 * 所以沉淀下来的内容下次提问时会被正常召回——这正是"用着用着知识库自己会长"的那一步。
 */
export async function distillAnswer(
  projectId: string,
  content: string,
  title?: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sources/from-answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, title }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) return { ok: false, error: data.error ?? `HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
