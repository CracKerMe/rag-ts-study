import type { CategoryMetrics, EvalCase, EvalCaseResult, EvalReport } from './types.js';
import type { RetrievedChunk, RetrieveTrace } from '../types.js';
import { matchesGold } from './match.js';

const UNCATEGORIZED = '未分类';

function matchesKeywords(keywords: string[], chunk: RetrievedChunk): boolean {
  const text = chunk.text.toLowerCase();
  return keywords.every((k) => text.includes(k.toLowerCase()));
}

/**
 * 单条用例的命中判定。
 *
 * 两种判定模型，按用例声明的 ground truth 自动选择：
 * - **名次型**（gold / expectedKeywords）：返回 Top-K 中第一个满足条件的分块名次，算 MRR；
 * - **覆盖型**（goldAll）：要求的分块必须全部召回，不看名次——全局性问题的正确答案本就
 *   散落在多个章节，而「按目录取正文」是按原文顺序返回的，名次只反映章节在文中的位置。
 *
 * 另外，声明了 expectStrategy 的用例还要求本轮实际走的检索策略与预期一致：策略选错
 * （该走全局的没走、不该走的走了）即便内容碰巧召回到了，也算未命中。
 */
export function judgeCase(evalCase: EvalCase, chunks: RetrievedChunk[], trace?: RetrieveTrace): EvalCaseResult {
  const { gold, goldAll, expectedKeywords, expectStrategy } = evalCase;
  const keywords = expectedKeywords?.length ? expectedKeywords : null;

  let rank: number | null = null;
  let matchedBy: EvalCaseResult['matchedBy'] = null;
  let coverage: EvalCaseResult['coverage'];
  let contentOk = false;

  if (goldAll?.length) {
    const covered = goldAll.filter((want) => chunks.some((chunk) => matchesGold(want, chunk))).length;
    coverage = { covered, total: goldAll.length };
    contentOk = covered === goldAll.length;
    if (contentOk) matchedBy = 'coverage';
  } else {
    for (let i = 0; i < chunks.length; i++) {
      if (gold && matchesGold(gold, chunks[i])) {
        rank = i + 1;
        matchedBy = 'gold';
        break;
      }
      if (!gold && keywords && matchesKeywords(keywords, chunks[i])) {
        rank = i + 1;
        matchedBy = 'keywords';
        break;
      }
    }
    contentOk = rank !== null;
  }

  const strategy = trace?.strategy ?? null;
  const strategyOk = expectStrategy === undefined ? undefined : strategy === expectStrategy;

  return {
    id: evalCase.id,
    category: evalCase.category || UNCATEGORIZED,
    query: evalCase.query,
    rank,
    hit: contentOk && strategyOk !== false,
    matchedBy,
    coverage,
    strategy,
    strategyOk,
    goldSource: goldSourceOf(evalCase),
    topSource: chunks[0] ? (chunks[0].filename || chunks[0].docId) : null,
  };
}

/** 展示用的期望来源名。覆盖型用例可能跨多份文档，此时列出去重后的全部来源 */
function goldSourceOf(evalCase: EvalCase): string | null {
  const golds = evalCase.goldAll?.length ? evalCase.goldAll : evalCase.gold ? [evalCase.gold] : [];
  if (golds.length === 0) return null;
  return [...new Set(golds.map((g) => g.filename || g.docId))].join('、');
}

/**
 * 命中率算全部用例，MRR 只算「按名次判定」的那部分——覆盖型用例没有有意义的名次，
 * 混进来会把 MRR 稀释成一个既不反映排序质量、也无法与历史数字对比的值。
 */
function aggregate(results: EvalCaseResult[]): CategoryMetrics {
  if (results.length === 0) return { total: 0, hitRate: 0, mrr: 0, ranked: 0 };
  const hits = results.filter((r) => r.hit).length;
  const ranked = results.filter((r) => r.matchedBy !== 'coverage' && !r.coverage);
  const rr = ranked.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0);
  return {
    total: results.length,
    hitRate: hits / results.length,
    mrr: ranked.length ? rr / ranked.length : 0,
    ranked: ranked.length,
  };
}

export type ReportMeta = Omit<EvalReport, 'results' | 'total' | 'hitRate' | 'mrr' | 'byCategory'>;

export function buildReport(results: EvalCaseResult[], meta: ReportMeta): EvalReport {
  const byCategory: Record<string, CategoryMetrics> = {};
  for (const category of new Set(results.map((r) => r.category))) {
    byCategory[category] = aggregate(results.filter((r) => r.category === category));
  }
  return { ...meta, results, ...aggregate(results), byCategory };
}
