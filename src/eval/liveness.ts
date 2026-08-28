import { listAllChunksByDocId, listDocs } from '../services/weaviate.js';
import { matchSnippet } from './match.js';
import type { EvalCase, EvalDataset, GoldChunk } from './types.js';

/**
 * gold 分块在当前知识库里的存活状态。
 *
 * 区分这几种状态是有意义的：数据集里的用例判不中，可能是「检索质量下降」，
 * 也可能是「这条用例的标准答案早就不在库里了」——后者是数据集过期，不是模型问题。
 * 二者混在一个命中率里，调参时会被带偏。
 */
export type GoldStatus =
  /** gold 分块原样还在（序号与内容都对得上） */
  | 'ok'
  /** 内容还在但换了序号：多半是改了 CHUNK_SIZE 重新入库，靠 snippet 仍能判定，可自动修正 */
  | 'drifted'
  /** 内容还在，但被重新分块拆开了：判定仍可靠锚点兜底，只是 gold 已不再对应完整一块 */
  | 'resplit'
  /** 来源还在，但找不到这段内容了：文档被改写或重新分块导致该片段消失 */
  | 'content-missing'
  /** 整个文档都不在该项目下了：被删除、换了项目，或被同名文件的新版本顶替掉了 */
  | 'source-missing'
  /** 该用例没有 gold（关键词兜底用例），无从检查 */
  | 'no-gold';

export interface GoldCheck {
  id: string;
  query: string;
  status: GoldStatus;
  goldSource: string | null;
  /** 数据集里记录的序号 */
  recordedIndex?: number;
  /** 靠 snippet 找到的实际序号（drifted 时有值） */
  actualIndex?: number;
}

export interface LivenessReport {
  checks: GoldCheck[];
  ok: GoldCheck[];
  drifted: GoldCheck[];
  /** 被重新分块拆开：还能评测，但 gold 已不精确，建议重新生成 */
  resplit: GoldCheck[];
  /** 已失效、无法再作为评测依据的用例 */
  stale: GoldCheck[];
  noGold: GoldCheck[];
}

/** 一条用例声明的全部 gold 分块（gold 与 goldAll 二者取其一，覆盖型用例可能跨多份文档） */
function goldsOf(evalCase: EvalCase): GoldChunk[] {
  if (evalCase.goldAll?.length) return evalCase.goldAll;
  return evalCase.gold ? [evalCase.gold] : [];
}

/** 状态由重到轻；一条用例里只要有一块出问题，整条用例就按最严重的那块论 */
const SEVERITY: GoldStatus[] = ['source-missing', 'content-missing', 'resplit', 'drifted', 'ok', 'no-gold'];

function worst(checks: GoldCheck[]): GoldCheck {
  return checks.slice().sort((a, b) => SEVERITY.indexOf(a.status) - SEVERITY.indexOf(b.status))[0]!;
}

function classifyOne(
  evalCase: EvalCase,
  gold: GoldChunk | undefined,
  chunks: { chunkIndex: number; text: string }[] | null,
): GoldCheck {
  const base = { id: evalCase.id, query: evalCase.query, goldSource: gold ? (gold.filename || gold.docId) : null };

  if (!gold) return { ...base, status: 'no-gold' };
  if (chunks === null) return { ...base, status: 'source-missing', recordedIndex: gold.chunkIndex };

  const atIndex = gold.chunkIndex === undefined ? undefined : chunks.find((c) => c.chunkIndex === gold.chunkIndex);

  // 序号对得上，且（有 snippet 时）内容也完整对得上 —— 原样存活
  if (atIndex && (!gold.snippet || matchSnippet(gold.snippet, atIndex.text) === 'exact')) {
    return { ...base, status: 'ok', recordedIndex: gold.chunkIndex };
  }

  // 序号对不上或内容变了，靠 snippet 全量找一遍。
  // 优先找整段还在的块（drifted，只是序号变了）；找不到再退到锚点命中（resplit，被拆开了）。
  if (gold.snippet) {
    const exact = chunks.find((c) => matchSnippet(gold.snippet!, c.text) === 'exact');
    if (exact) {
      return { ...base, status: 'drifted', recordedIndex: gold.chunkIndex, actualIndex: exact.chunkIndex };
    }
    const partial = chunks.find((c) => matchSnippet(gold.snippet!, c.text) === 'partial');
    if (partial) {
      return { ...base, status: 'resplit', recordedIndex: gold.chunkIndex, actualIndex: partial.chunkIndex };
    }
    return { ...base, status: 'content-missing', recordedIndex: gold.chunkIndex };
  }

  // 没有 snippet 兜底，序号又找不到：只能判定失效
  return { ...base, status: 'content-missing', recordedIndex: gold.chunkIndex };
}

/** 逐块检查一条用例声明的所有 gold，取最严重的状态作为该用例的结论 */
function classify(
  evalCase: EvalCase,
  chunksByDocId: Map<string, { chunkIndex: number; text: string }[] | null>,
): GoldCheck {
  const golds = goldsOf(evalCase);
  if (golds.length === 0) return classifyOne(evalCase, undefined, null);
  return worst(golds.map((gold) => classifyOne(evalCase, gold, chunksByDocId.get(gold.docId) ?? null)));
}

/**
 * 逐条核对数据集里的 gold 分块在目标项目下是否仍然存在。
 * 按文档分组批量拉取分块，每个文档只查一次库。
 *
 * docId 是内容寻址的：文档内容一改，docId 就变了，老 docId 直接查不到——这正是想要的，
 * 「内容已经不是当初那份了」本来就该判成数据集过期，而不是悄悄拿新内容继续评测。
 */
export async function checkGoldLiveness(dataset: EvalDataset, projectId: string): Promise<LivenessReport> {
  const liveDocIds = new Set((await listDocs(projectId)).map((doc) => doc.docId));

  const goldDocIds = [...new Set(dataset.cases.flatMap((c) => goldsOf(c).map((g) => g.docId)))];
  const chunksByDocId = new Map<string, { chunkIndex: number; text: string }[] | null>();

  for (const docId of goldDocIds) {
    chunksByDocId.set(docId, liveDocIds.has(docId) ? await listAllChunksByDocId(docId, projectId) : null);
  }

  const checks = dataset.cases.map((c) => classify(c, chunksByDocId));

  return {
    checks,
    ok: checks.filter((c) => c.status === 'ok'),
    drifted: checks.filter((c) => c.status === 'drifted'),
    resplit: checks.filter((c) => c.status === 'resplit'),
    stale: checks.filter((c) => c.status === 'content-missing' || c.status === 'source-missing'),
    noGold: checks.filter((c) => c.status === 'no-gold'),
  };
}

/**
 * 把 drifted 用例的 chunkIndex 就地更新为实际序号。
 * 重新分块后 snippet 兜底虽然还能判对，但序号一直是错的，
 * 下次内容再变一点就彻底失效；能修的时候顺手修掉。
 */
export function applyDriftFix(dataset: EvalDataset, report: LivenessReport): number {
  const byId = new Map(report.drifted.map((d) => [d.id, d]));
  let fixed = 0;
  for (const c of dataset.cases) {
    const drift = byId.get(c.id);
    // 覆盖型用例（goldAll）不自动修：报告里只带回「最严重的那一块」的实际序号，
    // 套到其余几块上会把正确的序号改错。这类用例靠 snippet 判定，漂移不影响结果。
    if (drift && c.gold && !c.goldAll?.length && drift.actualIndex !== undefined) {
      c.gold.chunkIndex = drift.actualIndex;
      fixed++;
    }
  }
  return fixed;
}
