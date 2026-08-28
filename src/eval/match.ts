import type { GoldChunk } from './types.js';

/**
 * gold 匹配的公共语义。命中判定（metrics）和存活性检查（liveness）必须用同一套规则：
 * 否则会出现「检查说 gold 还在、评测却判未命中」这种自相矛盾的结论。
 */

/** 分块入库前后空白可能被重排，比较正文时一律去掉空白 */
export function normalize(text: string): string {
  return text.replace(/\s+/g, '');
}

/**
 * 锚点长度：snippet 整段匹配不上时，退而认「开头这么多字」。
 * 重新分块后 gold 的 60 字 snippet 很可能横跨新的两块（分块变小时必然发生），
 * 只认整段包含会把「内容还在、只是被拆开了」误判成「内容已消失」。
 * 中文 24 字已足够独特，不至于误命中别的段落。
 */
export const GOLD_ANCHOR_CHARS = 24;

export type SnippetMatch =
  /** 整段 snippet 都在这一块里 */
  | 'exact'
  /** 只匹配上开头锚点：gold 被重新分块拆开了 */
  | 'partial'
  | 'none';

/** 反向包含时分块至少要有这么长，太短的片段（标题行、页码）容易误命中 */
const MIN_CONTAINED_CHARS = 12;

export function matchSnippet(snippet: string, text: string): SnippetMatch {
  const body = normalize(text);
  const want = normalize(snippet);
  if (body.includes(want)) return 'exact';
  // 分块比 snippet 大：snippet 开头这一截落在这块里
  if (want.length > GOLD_ANCHOR_CHARS && body.includes(want.slice(0, GOLD_ANCHOR_CHARS))) return 'partial';
  // 分块比 snippet 小：整块内容都被 snippet 涵盖。
  // 分块被切得比 snippet 还碎时（标题单独成块很常见）只有这条能认出来。
  if (body.length >= MIN_CONTAINED_CHARS && want.includes(body)) return 'partial';
  return 'none';
}

/** 分块正文是否含有 gold 片段（含被重新分块拆开的情况） */
export function containsSnippet(snippet: string, text: string): boolean {
  return matchSnippet(snippet, text) !== 'none';
}

/**
 * 文档必须一致（docId 严格相等——内容寻址后不再有「同一份文件两种路径写法」的歧义），
 * 且「分块序号相同」或「正文包含 gold 片段」二者满足其一。
 * 之所以留 snippet 兜底，是因为改了 CHUNK_SIZE/CHUNK_OVERLAP 重新入库后 chunkIndex 会整体漂移，
 * 若只认序号，调分块参数这类最需要评测的改动反而会让整个数据集失效。
 */
export function matchesGold(gold: GoldChunk, chunk: { docId: string; chunkIndex: number; text: string }): boolean {
  if (gold.docId !== chunk.docId) return false;
  if (gold.chunkIndex !== undefined && gold.chunkIndex === chunk.chunkIndex) return true;
  if (gold.snippet) return containsSnippet(gold.snippet, chunk.text);
  return false;
}
