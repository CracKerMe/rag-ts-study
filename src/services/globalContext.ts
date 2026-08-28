import { config } from '../config.js';
import { logger } from '../logger.js';
import { metadataOf, normalizeHeading, sectionKindOf } from './sections.js';
import { listDocumentChunks } from './weaviate.js';
import type { RetrievedChunk } from '../types.js';

/**
 * 全局性问题的上下文构建：不走 topK 语义召回，改为按目录取正文。
 *
 * 「这篇论文有哪些关键结论」这类问题，靠 topK 条分块天然答不好——答案不在某几个分块里，
 * 而在文档的整体结构中。而向量检索又必然只返回 K 条，于是要么捞到附录数值表格（本项目
 * 实测的失败案例），要么捞到某个碰巧措辞相近的段落，两种都答不对。
 *
 * 既然此时检索范围已经收窄到一两份文档，就没必要再猜"哪几块最相关"：直接按章节优先级
 * 把正文喂进去。摘要/引言/结论最能承载"关键结论"，排最前；其余正文次之；附录最后；
 * 参考文献除非没别的可放，否则不进上下文。
 */

/** 一份文档最多参与全局上下文的数量：再多就不是"读这份文档"而是"读整个库"了 */
export const MAX_GLOBAL_DOCS = 2;

/** 最能回答「整体讲了什么 / 有哪些结论」的章节，优先塞进预算 */
const KEY_SECTIONS =
  /^(abstract|summary|introduction|conclusions?|discussion|overview|摘要|概述|概要|引言|前言|背景|结论|总结|小结|综述|总体情况)$/i;

/** 章节优先级：数字越小越先进上下文 */
function priorityOf(chunk: RetrievedChunk): number {
  const kind = sectionKindOf(chunk);
  if (kind === 'boilerplate') return 3;
  if (kind === 'appendix') return 2;

  const { headingPath, heading } = metadataOf(chunk);
  const path = headingPath?.length ? headingPath : heading ? [heading] : [];
  const isKey = path.some((raw) => KEY_SECTIONS.test(normalizeHeading(raw)));
  return isKey ? 0 : 1;
}

/**
 * 按目录取正文，拼出一份全局问答用的上下文。
 *
 * 预算按字符算而不是按块数：分块大小可配置（CHUNK_SIZE），按块数限制在不同配置下
 * 意味着完全不同的上下文规模。超预算时按章节优先级降级，而不是简单截断——
 * 截断会把结论章节（通常排在文档末尾）整个切掉，恰好丢的就是最该保留的部分。
 *
 * @returns 按文档顺序、文档内按 chunkIndex 升序排列的分块；取不到内容时返回空数组，
 *          由调用方退回普通检索。
 */
export async function buildGlobalContext(
  docIds: string[],
  projectId: string,
  signal?: AbortSignal,
): Promise<RetrievedChunk[]> {
  const targets = docIds.slice(0, MAX_GLOBAL_DOCS);
  if (targets.length === 0) return [];

  const perDoc = await Promise.all(targets.map((docId) => listDocumentChunks(docId, projectId, signal)));
  const budget = config.retrieval.globalContextMaxChars;
  // 多份文档平分预算，避免第一份把额度吃光、第二份一个字都进不去
  const perDocBudget = Math.floor(budget / targets.length);

  const picked = perDoc.flatMap((chunks) => selectWithinBudget(chunks, perDocBudget));
  if (picked.length > 0) {
    logger.debug(
      `[retrieve] 全局问题按目录取正文：${targets.length} 份文档、${picked.length} 块、` +
        `${picked.reduce((sum, c) => sum + c.text.length, 0)} 字符`,
    );
  }
  return picked;
}

/**
 * 在字符预算内按章节优先级挑分块，最后仍按 chunkIndex 升序返回——
 * 让模型按文档本来的阅读顺序看到内容，而不是按我们的优先级顺序。
 */
export function selectWithinBudget(chunks: RetrievedChunk[], budgetChars: number): RetrievedChunk[] {
  const ordered = chunks
    .map((chunk, position) => ({ chunk, priority: priorityOf(chunk), position }))
    // 同优先级内保持原文顺序：章节内部的分块必须连着读才成句
    .sort((a, b) => a.priority - b.priority || a.position - b.position);

  const picked: RetrievedChunk[] = [];
  let used = 0;
  for (const { chunk } of ordered) {
    const cost = chunk.text.length;
    if (used + cost > budgetChars) {
      // 不 break：后面可能还有更短的分块塞得进来。但已经很满时继续扫没有意义
      if (used >= budgetChars * 0.95) break;
      continue;
    }
    picked.push(chunk);
    used += cost;
  }
  return picked.sort((a, b) => a.chunkIndex - b.chunkIndex);
}
