import type { CategoryMetrics, EvalCase, EvalCaseResult, EvalReport } from './types.js';
import type { RetrievedChunk } from '../types.js';
import { matchesGold } from './match.js';

const UNCATEGORIZED = '未分类';

function matchesKeywords(keywords: string[], chunk: RetrievedChunk): boolean {
  const text = chunk.text.toLowerCase();
  return keywords.every((k) => text.includes(k.toLowerCase()));
}

/**
 * 单条用例的命中判定：返回 Top-K 中第一个满足判定条件的分块名次（1-based）。
 * gold 优先，缺 gold 时退回关键词匹配，两者都没有则该用例无法判定（记为未命中）。
 */
export function judgeCase(evalCase: EvalCase, chunks: RetrievedChunk[]): EvalCaseResult {
  const { gold, expectedKeywords } = evalCase;
  const keywords = expectedKeywords?.length ? expectedKeywords : null;

  let rank: number | null = null;
  let matchedBy: EvalCaseResult['matchedBy'] = null;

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

  return {
    id: evalCase.id,
    category: evalCase.category || UNCATEGORIZED,
    query: evalCase.query,
    rank,
    hit: rank !== null,
    matchedBy,
    goldSource: gold ? (gold.filename || gold.docId) : null,
    topSource: chunks[0] ? (chunks[0].filename || chunks[0].docId) : null,
  };
}

function aggregate(results: EvalCaseResult[]): CategoryMetrics {
  if (results.length === 0) return { total: 0, hitRate: 0, mrr: 0 };
  const hits = results.filter((r) => r.hit).length;
  const rr = results.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0);
  return { total: results.length, hitRate: hits / results.length, mrr: rr / results.length };
}

export type ReportMeta = Omit<EvalReport, 'results' | 'total' | 'hitRate' | 'mrr' | 'byCategory'>;

export function buildReport(results: EvalCaseResult[], meta: ReportMeta): EvalReport {
  const byCategory: Record<string, CategoryMetrics> = {};
  for (const category of new Set(results.map((r) => r.category))) {
    byCategory[category] = aggregate(results.filter((r) => r.category === category));
  }
  return { ...meta, results, ...aggregate(results), byCategory };
}
