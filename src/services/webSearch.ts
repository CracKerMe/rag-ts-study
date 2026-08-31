import { config } from "../config.js";
import { logger } from "../logger.js";

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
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

/** 文件类型 → URL 扩展名匹配规则 */
const FILETYPE_EXTENSIONS: Record<FiletypeFilter, string[]> = {
  pdf: [".pdf"],
  doc: [".doc"],
  docx: [".docx"],
  ppt: [".ppt"],
  pptx: [".pptx"],
  xls: [".xls"],
  xlsx: [".xlsx"],
  txt: [".txt"],
  md: [".md", ".markdown"],
  csv: [".csv"],
  json: [".json"],
  xml: [".xml"],
  html: [".html", ".htm"],
};

/** 将文件类型追加到搜索查询（类似 Google 的 filetype:pdf 语法） */
function appendFiletypeToQuery(
  query: string,
  filetype: FiletypeFilter,
): string {
  // 已经包含 filetype: 语法就不重复追加
  if (/filetype\s*:\s*\w+/i.test(query)) return query;
  return `${query} filetype:${filetype}`;
}

/** 根据 URL 扩展名判断是否匹配指定文件类型 */
function matchesFiletype(url: string, filetype: FiletypeFilter): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    // 去掉查询参数和 hash 后匹配扩展名
    const exts = FILETYPE_EXTENSIONS[filetype];
    return exts.some((ext) => pathname.endsWith(ext));
  } catch {
    return false;
  }
}

export type WebSearchProvider = "tavily" | "brave" | "searxng" | "duckduckgo";

export interface WebSearchResult {
  results: WebSearchHit[];
  /** 实际返回结果的引擎；所有引擎都没结果时为 null */
  provider: WebSearchProvider | null;
  /** 使用了免 Key 引擎，或更高优先级引擎失败后发生了降级 */
  degraded: boolean;
  cached: boolean;
  failures: string[];
  /** 本页结果在整体序列中的起始下标 */
  offset: number;
  /** 是否还能继续往后翻页 */
  hasMore: boolean;
}

interface ProviderSpec {
  name: WebSearchProvider;
  /** 该引擎能翻到的 offset 上限（不含）；超过就直接跳过它 */
  maxOffset: number;
  run: (limit: number, offset: number) => Promise<WebSearchHit[]>;
}

/** 单次搜索/抓取的网络超时 */
const SEARCH_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 20_000;
/** 每个引擎最多重试 2 次（共 3 次请求），限流/超时/网络抖动才重试 */
const SEARCH_RETRIES = 2;
const RETRY_DELAY_MS = 400;
/** 被限流（429）时的退避起点，明显长于普通网络错误 */
const RATE_LIMIT_DELAY_MS = 1_500;
/** 单次退避的上限，避免 Retry-After 给个几分钟把请求挂死 */
const MAX_RETRY_DELAY_MS = 5_000;
const MAX_CACHE_ENTRIES = 100;
/** 翻页能翻到的最深位置，再往后基本都是噪声，也挡住无限翻页 */
const MAX_OFFSET = 200;
/** Tavily 单次 max_results 的上限 */
const TAVILY_MAX_RESULTS = 20;
/** Brave 的 offset 参数是页码，官方上限 9 */
const BRAVE_MAX_PAGE_OFFSET = 9;
/** SearXNG 每页返回的条数（各实例基本都是 20） */
const SEARXNG_PAGE_SIZE = 20;
/** 一次翻页最多向 SearXNG 请求几页，避免 limit 大时把实例打爆 */
const SEARXNG_MAX_PAGES_PER_CALL = 3;
/** 抓取网页时最多读取的字节数，避免一个超大页面把内存打满 */
const MAX_FETCH_BYTES = 5 * 1024 * 1024;
/** 入库正文的字符上限 */
const MAX_TEXT_CHARS = 200_000;

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface CacheEntry {
  expiresAt: number;
  value: WebSearchResult;
}

const searchCache = new Map<string, CacheEntry>();

/** 默认的 DuckDuckGo 无 Key 降级也能让「全网检索」可用 */
export function isWebSearchConfigured(): boolean {
  return Boolean(
    config.webSearch.tavilyKey ||
      config.webSearch.braveKey ||
      config.webSearch.searxngUrl ||
      config.webSearch.duckDuckGoEnabled,
  );
}

/**
 * 全网检索：Tavily → Brave → SearXNG → DuckDuckGo。
 * 取第一个有结果的引擎，单个引擎遇到限流/服务端错误/网络故障会退避重试。
 * offset 是「跳过前多少条结果」，各引擎的翻页参数不同（Brave 按页、SearXNG 按 pageno、
 * DuckDuckGo 按结果下标、Tavily 只能多取再切片），所以每个引擎都有自己的 maxOffset，
 * 翻不到那么深的引擎会被跳过而不是报错。
 * DuckDuckGo HTML 不需要 Key，但它是最后兜底，可能被反爬限制；稳定生产环境建议配自建 SearXNG。
 *
 * @param filetype 可选的文件类型过滤（如 'pdf'），追加 filetype:xxx 到查询并过滤结果
 */
export async function searchWeb(
  query: string,
  limit = 20,
  offset = 0,
  filetype?: FiletypeFilter,
  pinnedProvider?: WebSearchProvider | null,
): Promise<WebSearchResult> {
  if (!isWebSearchConfigured()) {
    throw new Error(
      "全网检索已关闭。请配置 TAVILY_API_KEY、BRAVE_API_KEY 或 SEARXNG_URL，" +
        "或将 DUCKDUCKGO_SEARCH_ENABLED 设为 true。",
    );
  }

  const normalizedQuery = query.trim();
  const normalizedLimit = Math.min(Math.max(Math.trunc(limit) || 20, 1), 20);
  const normalizedOffset = Math.min(
    Math.max(Math.trunc(offset) || 0, 0),
    MAX_OFFSET,
  );
  const cacheKey = `${normalizedLimit}:${normalizedOffset}:${filetype ?? ""}:${pinnedProvider ?? ""}:${normalizedQuery.toLocaleLowerCase()}`;
  const cached = readCache(cacheKey);
  if (cached)
    return {
      ...cached,
      results: [...cached.results],
      failures: [...cached.failures],
      cached: true,
    };

  const providers = buildProviders(normalizedQuery, normalizedLimit, filetype);
  // 翻页时钉死首页用过的引擎：各引擎的结果序列互不相同，中途换引擎会让 offset 对不上，
  // 翻出来的既可能重复也可能整段跳过。钉住的引擎不可用时宁可报错让用户重试，也不偷偷换人。
  const active = pinnedProvider
    ? providers.filter((provider) => provider.name === pinnedProvider)
    : providers;
  if (pinnedProvider && active.length === 0) {
    throw new Error(`${pinnedProvider} 当前不可用，请重新发起一次搜索。`);
  }

  const failures: string[] = [];
  let attempted = 0;
  for (const provider of active) {
    const providerIndex = providers.indexOf(provider);
    // 这一页超出该引擎的翻页能力，换下一个引擎，不算失败
    if (normalizedOffset >= provider.maxOffset) continue;
    attempted++;
    try {
      let hits = dedupeByUrl(
        await provider.run(normalizedLimit, normalizedOffset),
      );

      // 文件类型后过滤：即使查询语法被部分引擎忽略，仍按 URL 扩展名兜底过滤
      if (filetype) {
        const typedHits = hits.filter((hit) =>
          matchesFiletype(hit.url, filetype),
        );
        // filetype 过滤后有结果就用，没有则放宽限制：DuckDuckGo 等引擎不支持
        // filetype: 语法，后置过滤可能误杀全部结果，此时返回不带 filetype 的原始结果
        // 比返回空更好（用户至少能看到相关内容）。
        if (typedHits.length > 0) {
          hits = typedHits;
        } else {
          logger.debug(
            `[web-search] filetype:${filetype} 后过滤为空，放宽为不限类型`,
          );
        }
      }

      hits = hits.slice(0, normalizedLimit);
      if (hits.length > 0) {
        const result: WebSearchResult = {
          results: hits,
          provider: provider.name,
          degraded: provider.name === "duckduckgo" || providerIndex > 0,
          cached: false,
          failures,
          offset: normalizedOffset,
          // 没取满一页说明后面没了；也不能翻过引擎自身的上限
          hasMore:
            hits.length >= normalizedLimit &&
            normalizedOffset + normalizedLimit <
              Math.min(provider.maxOffset, MAX_OFFSET),
        };
        writeCache(cacheKey, result);
        return result;
      }
      // 钉住引擎时空结果就是「翻到底了」，不再往下试别的引擎
      if (pinnedProvider) break;
      logger.warn(`[web-search] ${provider.name} 无结果，尝试下一个引擎`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`[web-search] ${provider.name} 检索失败: ${message}`);
      failures.push(`${provider.name}: ${message}`);
    }
  }
  if (attempted > 0 && failures.length === attempted) {
    throw new Error(`全网检索失败（${failures.join("；")}）`);
  }
  return {
    results: [],
    // 钉住引擎时把它原样带回去，前端才能在重试/继续翻页时接着钉同一个
    provider: pinnedProvider ?? null,
    degraded: failures.length > 0,
    cached: false,
    failures,
    offset: normalizedOffset,
    hasMore: false,
  };
}

function buildProviders(
  query: string,
  limit: number,
  filetype?: FiletypeFilter,
): ProviderSpec[] {
  const providers: ProviderSpec[] = [];
  // Tavily 和 Brave 原生支持 filetype: 语法，追加到查询里能提高命中率；
  // SearXNG 和 DuckDuckGo 不支持该语法，追加后反而会被当作字面文本搜索，
  // 导致结果为空或报错——这两者只靠后置 URL 扩展名过滤即可。
  const queryForTavily = filetype
    ? appendFiletypeToQuery(query, filetype)
    : query;
  const queryForBrave = filetype
    ? appendFiletypeToQuery(query, filetype)
    : query;
  if (config.webSearch.tavilyKey) {
    const key = config.webSearch.tavilyKey;
    // Tavily 没有翻页参数，只能一次多取再切片，max_results 上限 20
    providers.push({
      name: "tavily",
      maxOffset: TAVILY_MAX_RESULTS,
      run: (pageLimit, pageOffset) =>
        searchTavily(queryForTavily, pageLimit, pageOffset, key),
    });
  }
  if (config.webSearch.braveKey) {
    const key = config.webSearch.braveKey;
    // Brave 的 offset 是页码，最大 9，所以最深能翻到 10 页
    providers.push({
      name: "brave",
      maxOffset: limit * (BRAVE_MAX_PAGE_OFFSET + 1),
      run: (pageLimit, pageOffset) =>
        searchBrave(queryForBrave, pageLimit, pageOffset, key),
    });
  }
  if (config.webSearch.searxngUrl) {
    const baseUrl = config.webSearch.searxngUrl;
    providers.push({
      name: "searxng",
      maxOffset: MAX_OFFSET,
      run: (pageLimit, pageOffset) =>
        searchSearXNG(query, pageLimit, pageOffset, baseUrl),
    });
  }
  if (config.webSearch.duckDuckGoEnabled) {
    providers.push({
      name: "duckduckgo",
      maxOffset: MAX_OFFSET,
      run: (pageLimit, pageOffset) =>
        searchDuckDuckGo(query, pageLimit, pageOffset),
    });
  }
  return providers;
}

function readCache(key: string): WebSearchResult | null {
  const entry = searchCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    searchCache.delete(key);
    return null;
  }
  // Map 的插入顺序同时当作简单 LRU，命中后移到末尾。
  searchCache.delete(key);
  searchCache.set(key, entry);
  return entry.value;
}

function writeCache(key: string, value: WebSearchResult): void {
  if (config.webSearch.cacheTtlMs <= 0) return;
  searchCache.set(key, {
    expiresAt: Date.now() + config.webSearch.cacheTtlMs,
    value,
  });
  while (searchCache.size > MAX_CACHE_ENTRIES) {
    const oldest = searchCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    searchCache.delete(oldest);
  }
}

function dedupeByUrl(hits: WebSearchHit[]): WebSearchHit[] {
  const seen = new Set<string>();
  return hits.filter((hit) => {
    if (!hit.url || seen.has(hit.url)) return false;
    seen.add(hit.url);
    return true;
  });
}

async function searchBrave(
  query: string,
  limit: number,
  offset: number,
  apiKey: string,
): Promise<WebSearchHit[]> {
  const count = Math.min(limit, 20);
  // Brave 按页翻，页大小就是 count；调用方的 offset 始终是 limit 的整数倍
  const page = Math.min(Math.floor(offset / count), BRAVE_MAX_PAGE_OFFSET);
  const params = new URLSearchParams({
    q: query,
    count: String(count),
    offset: String(page),
  });
  const res = await fetchSearch(
    "brave",
    `https://api.search.brave.com/res/v1/web/search?${params}`,
    {
      headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
    },
  );
  const data = (await res.json()) as {
    web?: {
      results?: { title?: string; url?: string; description?: string }[];
    };
  };
  return (data.web?.results ?? []).flatMap((r) =>
    r.url
      ? [
          {
            title: r.title?.trim() || r.url,
            url: r.url,
            snippet: stripTags(r.description ?? ""),
          },
        ]
      : [],
  );
}

async function searchTavily(
  query: string,
  limit: number,
  offset: number,
  apiKey: string,
): Promise<WebSearchHit[]> {
  // Tavily 没有 offset/page 参数，只能多取一批再本地切片
  const maxResults = Math.min(offset + limit, TAVILY_MAX_RESULTS);
  const res = await fetchSearch("tavily", "https://api.tavily.com/search", {
    method: "POST",
    // Tavily 新版认证走 Authorization 头，请求体里的 api_key 是旧版兼容写法
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      query,
      max_results: maxResults,
      search_depth: "basic",
    }),
  });
  const data = (await res.json()) as {
    results?: { title?: string; url?: string; content?: string }[];
  };
  return (data.results ?? [])
    .flatMap((r) =>
      r.url
        ? [
            {
              title: r.title?.trim() || r.url,
              url: r.url,
              snippet: stripTags(r.content ?? ""),
            },
          ]
        : [],
    )
    .slice(offset);
}

async function searchSearXNG(
  query: string,
  limit: number,
  offset: number,
  baseUrl: string,
): Promise<WebSearchHit[]> {
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl);
  } catch {
    throw new Error(`SEARXNG_URL 不是合法地址: ${baseUrl}`);
  }
  if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
    throw new Error(
      `SEARXNG_URL 只支持 http/https（当前 ${endpoint.protocol}）`,
    );
  }
  if (endpoint.pathname === "/" || endpoint.pathname === "")
    endpoint.pathname = "/search";
  endpoint.searchParams.set("q", query);
  endpoint.searchParams.set("format", "json");
  // SearXNG 一页固定 20 条左右，先算出覆盖到 offset 的页码，多余的再本地切掉
  const skip = offset % SEARXNG_PAGE_SIZE;
  const firstPage = Math.floor(offset / SEARXNG_PAGE_SIZE) + 1;
  const pageCount = Math.min(
    Math.ceil((skip + limit) / SEARXNG_PAGE_SIZE),
    SEARXNG_MAX_PAGES_PER_CALL,
  );

  const collected: WebSearchHit[] = [];
  for (
    let page = firstPage;
    page < firstPage + Math.max(pageCount, 1);
    page++
  ) {
    endpoint.searchParams.set("pageno", String(page));
    const res = await fetchSearch("searxng", endpoint, {
      headers: { Accept: "application/json", "User-Agent": UA },
    });
    const data = (await res.json()) as {
      results?: { title?: string; url?: string; content?: string }[];
    };
    const hits = (data.results ?? []).flatMap((r) =>
      r.url
        ? [
            {
              title: normalizeText(r.title ?? "") || r.url,
              url: r.url,
              snippet: normalizeText(r.content ?? ""),
            },
          ]
        : [],
    );
    // 这一页就没结果了，再往后翻也是空的
    if (hits.length === 0) break;
    collected.push(...hits);
  }
  return collected.slice(skip, skip + limit);
}

async function searchDuckDuckGo(
  query: string,
  limit: number,
  offset: number,
): Promise<WebSearchHit[]> {
  // html 版对 GET 拦得比 POST 狠；lite 版结构更简单、更少触发验证，作为第二道兜底。
  const endpoints = [
    { name: "duckduckgo", url: "https://html.duckduckgo.com/html/" },
    { name: "duckduckgo-lite", url: "https://lite.duckduckgo.com/lite/" },
  ];
  const body = new URLSearchParams({ q: query, kl: "wt-wt" });
  if (offset > 0) {
    // s 是结果起始下标，dc 是「已展示条数」，缺一个都会被当成第一页
    body.set("s", String(offset));
    body.set("dc", String(offset + 1));
  }

  let lastError: unknown;
  for (const endpoint of endpoints) {
    try {
      const res = await fetchSearch(endpoint.name, endpoint.url, {
        method: "POST",
        headers: {
          "User-Agent": UA,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          Referer: "https://duckduckgo.com/",
        },
        body: body.toString(),
      });
      const html = await res.text();
      if (/captcha|anomaly-modal|bots use duckduckgo/i.test(html)) {
        throw new Error(`${endpoint.name} 触发了反爬验证`);
      }
      const hits = parseDuckDuckGoResults(html).slice(0, limit);
      if (hits.length > 0) return hits;
      lastError = new Error(`${endpoint.name} 无结果`);
    } catch (err) {
      lastError = err;
      logger.warn(
        `[web-search] ${endpoint.name} 失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (lastError instanceof Error && /无结果$/.test(lastError.message))
    return [];
  throw lastError instanceof Error
    ? lastError
    : new Error("DuckDuckGo 检索失败");
}

/** DuckDuckGo 没有稳定 API，解析时同时兼容 HTML 版与 Lite 版的链接与 snippet class。 */
export function parseDuckDuckGoResults(html: string): WebSearchHit[] {
  const anchors: {
    start: number;
    end: number;
    attrs: string;
    inner: string;
  }[] = [];
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const classes = readHtmlAttribute(match[1], "class").split(/\s+/);
    if (!classes.includes("result__a") && !classes.includes("result-link"))
      continue;
    anchors.push({
      start: match.index,
      end: anchorRegex.lastIndex,
      attrs: match[1],
      inner: match[2],
    });
  }

  return anchors.flatMap((anchor, index) => {
    const rawHref = readHtmlAttribute(anchor.attrs, "href");
    const url = unwrapDuckDuckGoUrl(rawHref);
    if (!url) return [];
    const following = html.slice(
      anchor.end,
      anchors[index + 1]?.start ?? html.length,
    );
    const snippetMatch = following.match(
      /<(?:a|div|td)\b[^>]*class=["'][^"']*(?:result__snippet|result-snippet)[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|td)>/i,
    );
    return [
      {
        title: normalizeText(anchor.inner) || url,
        url,
        snippet: snippetMatch ? normalizeText(snippetMatch[1]) : "",
      },
    ];
  });
}

function readHtmlAttribute(attrs: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = attrs.match(
    new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"),
  );
  return match ? decodeEntities(match[2]).trim() : "";
}

function unwrapDuckDuckGoUrl(rawHref: string): string | null {
  if (!rawHref) return null;
  try {
    const url = new URL(rawHref, "https://duckduckgo.com");
    if (
      url.hostname === "duckduckgo.com" ||
      url.hostname.endsWith(".duckduckgo.com")
    ) {
      const target = url.searchParams.get("uddg");
      if (!target) return null;
      const unwrapped = new URL(target);
      return unwrapped.protocol === "http:" || unwrapped.protocol === "https:"
        ? unwrapped.href
        : null;
    }
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

class SearchHttpError extends Error {
  constructor(
    provider: string,
    readonly status: number,
  ) {
    super(`${provider} 返回 HTTP ${status}`);
  }
}

async function fetchSearch(
  provider: string,
  input: string | URL,
  init: RequestInit,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= SEARCH_RETRIES; attempt++) {
    let retryAfterMs: number | null = null;
    try {
      const res = await fetch(input, {
        ...init,
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      });
      if (res.ok) return res;
      const error = new SearchHttpError(provider, res.status);
      retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
      await res.body?.cancel().catch(() => {});
      if (!isRetryableSearchError(error) || attempt === SEARCH_RETRIES)
        throw error;
      lastError = error;
    } catch (err) {
      if (!isRetryableSearchError(err) || attempt === SEARCH_RETRIES) throw err;
      lastError = err;
    }
    await delay(retryAfterMs ?? backoffMs(lastError, attempt));
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`${provider} 检索失败`);
}

/** 429 退避得比普通网络错误久，否则第二次照样被限流 */
function backoffMs(error: unknown, attempt: number): number {
  const base =
    error instanceof SearchHttpError && error.status === 429
      ? RATE_LIMIT_DELAY_MS
      : RETRY_DELAY_MS;
  return Math.min(base * 2 ** attempt, MAX_RETRY_DELAY_MS);
}

/** Retry-After 可能是秒数，也可能是 HTTP 日期；给不出合法值就返回 null 走默认退避 */
function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0)
    return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
  const at = Date.parse(header);
  if (!Number.isNaN(at))
    return Math.min(Math.max(at - Date.now(), 0), MAX_RETRY_DELAY_MS);
  return null;
}

/** 4xx 里只有 408/425/429 值得重试，401/403（Key 无效）重试多少次都是一样的结果 */
function isRetryableSearchError(error: unknown): boolean {
  if (error instanceof SearchHttpError) {
    return (
      error.status === 408 ||
      error.status === 425 ||
      error.status === 429 ||
      error.status >= 500
    );
  }
  // fetch 网络错误和 AbortSignal.timeout() 都是 Error，允许短暂重试。
  return error instanceof Error;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------- 网页抓取 ----------

/** 只允许抓公网 http(s) 地址，挡掉 file:// 与指向内网/本机的 URL（SSRF） */
export function assertFetchableUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`不是合法的网址: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`只支持 http/https 网址（当前 ${url.protocol}）`);
  }
  if (isPrivateHost(url.hostname)) {
    throw new Error(`拒绝抓取内网/本机地址: ${url.hostname}`);
  }
  return url;
}

/**
 * 内网地址判定：只看 URL 里的字面量主机名，DNS 解析后指向内网的域名拦不住
 * （要彻底防住得在 socket 层校验解析结果），这里挡的是最常见的误用与直接探测。
 */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  )
    return true;
  if (
    host === "::1" ||
    host === "::" ||
    host.startsWith("fc") ||
    host.startsWith("fd")
  )
    return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * 抓取网页并转成 Markdown 形式的正文（入库用）。
 * 标题转 `#`、列表转 `-`，与 parseDocument 的输出保持一致，分块器才能识别出章节。
 */
export async function fetchWebContent(
  rawUrl: string,
): Promise<{ title: string; text: string }> {
  const url = assertFetchableUrl(rawUrl);
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.7",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`抓取失败（HTTP ${res.status}）: ${url.href}`);
  // 跟随重定向后可能落到内网地址，再校验一次最终 URL
  if (res.url && res.url !== url.href) assertFetchableUrl(res.url);

  const contentType = res.headers.get("content-type") ?? "";
  const body = await readCapped(res, MAX_FETCH_BYTES);

  if (!contentType.includes("html") && !contentType.includes("xml")) {
    // 纯文本（.md/.txt/接口返回等）直接入库；二进制内容当不可用处理
    if (
      contentType &&
      !contentType.startsWith("text/") &&
      !contentType.includes("json")
    ) {
      throw new Error(`不支持的内容类型: ${contentType}`);
    }
    return { title: url.hostname, text: body.slice(0, MAX_TEXT_CHARS) };
  }

  const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? normalizeText(titleMatch[1]) : url.hostname;
  return {
    title: title || url.hostname,
    text: htmlToMarkdown(body).slice(0, MAX_TEXT_CHARS),
  };
}

/** 按字节上限读取响应体，超过上限就截断，避免超大页面撑爆内存 */
async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let out = "";
  let read = 0;
  try {
    while (read < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.byteLength;
      out += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out + decoder.decode();
}

const NOISE_TAGS = [
  "script",
  "style",
  "noscript",
  "nav",
  "footer",
  "header",
  "aside",
  "form",
  "svg",
];

function htmlToMarkdown(html: string): string {
  // 注释里常塞着被下线的模块（`<!-- 来源: -->` 之类），去标签后会留下 `-->` 碎片
  let cleaned = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of NOISE_TAGS) {
    cleaned = cleaned.replace(
      new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`, "gi"),
      "",
    );
  }
  // 正文优先取 <article>/<main>，取不到再退回整页
  const body =
    cleaned.match(/<article[^>]*>([\s\S]*?)<\/article>/i)?.[1] ??
    cleaned.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1] ??
    cleaned;

  const blocks: { tag: string; text: string }[] = [];
  const blockRegex = /<(h[1-6]|p|li|pre|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(body)) !== null) {
    const tag = match[1].toLowerCase();
    const text = normalizeText(match[2]);
    if (!text) continue;
    if (tag.startsWith("h"))
      blocks.push({ tag, text: `${"#".repeat(Number(tag[1]))} ${text}` });
    else if (tag === "li") blocks.push({ tag, text: `- ${text}` });
    else if (tag === "pre")
      blocks.push({ tag, text: "```\n" + text + "\n```" });
    else if (tag === "blockquote") blocks.push({ tag, text: `> ${text}` });
    // 过短的 <p> 基本是「展开」「上一篇」这类零碎 UI 文案，留着只会污染分块
    else if (text.length >= 4) blocks.push({ tag, text });
  }

  const kept = dropNavRuns(blocks);
  if (kept.length > 0) {
    // 相邻列表项之间只空一行，其余块之间空两行，输出才是正常的 Markdown 列表
    return kept.reduce((acc, block, i) => {
      if (i === 0) return block.text;
      const glue =
        block.tag === "li" && kept[i - 1].tag === "li" ? "\n" : "\n\n";
      return acc + glue + block.text;
    }, "");
  }
  // 一个语义块都没匹配到（SPA 骨架页等）：退化成整页去标签文本
  return normalizeText(body);
}

/** 一条导航项的字数上限，超过就当正文列表看待 */
const NAV_ITEM_MAX_CHARS = 24;
/** 连续多少条短列表项才判定为导航/页脚链接堆 */
const NAV_RUN_MIN = 5;

/**
 * 丢掉导航栏与页脚的链接堆。
 * 很多站点（政务、新闻门户、文档站）不用 <nav>/<footer> 而是拿 <ul> 直接排导航，
 * 按标签过滤挡不住，入库后就是几十条「首页 | 简 | 繁 | 登录」污染检索。
 * 判据是形态而非站点：连续 NAV_RUN_MIN 条以上、每条都短于 NAV_ITEM_MAX_CHARS 的列表项，
 * 正文里几乎不会这样写，导航和友链则必然如此。
 */
function dropNavRuns(
  blocks: { tag: string; text: string }[],
): { tag: string; text: string }[] {
  const out: { tag: string; text: string }[] = [];
  let run: { tag: string; text: string }[] = [];
  const flush = (): void => {
    if (run.length < NAV_RUN_MIN) out.push(...run);
    run = [];
  };
  for (const block of blocks) {
    // 去掉 "- " 前缀再量长度，中文导航项普遍两三个字
    if (block.tag === "li" && block.text.length - 2 <= NAV_ITEM_MAX_CHARS)
      run.push(block);
    else {
      flush();
      out.push(block);
    }
  }
  flush();
  return out;
}

function normalizeText(fragment: string): string {
  return decodeEntities(stripTags(fragment))
    .replace(/[ \t ]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripTags(fragment: string): string {
  return fragment.replace(/<[^>]+>/g, " ");
}

const ENTITIES: Record<string, string> = {
  nbsp: " ",
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      safeCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(Number(dec)))
    .replace(
      /&([a-z]+);/gi,
      (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole,
    );
}

function safeCodePoint(code: number): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : "";
}
