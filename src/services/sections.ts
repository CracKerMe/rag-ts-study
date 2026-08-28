import { config } from '../config.js';
import type { ChunkMetadata, RetrievedChunk } from '../types.js';

/**
 * 分块所属章节的「内容属性」分类。
 *
 * 起因：一篇 arXiv 论文入库后 760 个分块里，631 块属于 Appendix、24 块属于 References，
 * 正文只有 102 块——检索每次从 760 块里捞 topK 条，光按比例就有极大概率捞到附录和参考文献。
 * 「这篇论文有哪些关键结论」这类问题因此被数值表格和文献列表挤满上下文，模型只能回答
 * 「根据现有资料无法回答」。
 *
 * 章节结构在入库时已由 chunker 写进 metadata.headingPath，这里直接复用，不需要重新入库。
 */
export type SectionKind = 'content' | 'appendix' | 'boilerplate';

/**
 * 「结构性非内容」章节：参考文献、致谢这类几乎不可能成为任何问题答案的部分。
 * 刻意不含「摘要」「引言」——那些是正文，而且恰恰是全局性问题最需要的部分。
 */
const BOILERPLATE =
  /^(references?|bibliography|acknowledge?ments?|参考文献|参考资料|引用文献|致谢|鸣谢)$/i;

/** 附录类章节：常含真内容（本文那份附录里就有防御方案与相似度分析），只降权不剔除 */
const APPENDIX = /^(appendix(\s+[a-z0-9]+)?|supplementary(\s+materials?)?|附录[a-z0-9]*|附件[a-z0-9]*|补充材料)$/i;

/**
 * 章节标题里的编号前缀。判断属性时要先剥掉：`6 Conclusion`、`A Context-Bound Defense`、
 * `五、参考文献` 剥不干净就一个都匹配不上。
 *
 * 「单个字母」和「中文数字」这两种编号必须跟一个分隔符（空格或标点）才算数，否则
 * `References` 会被当成编号 `R` + 标题 `eferences`，参考文献就永远认不出来了。
 */
export const NUMBERING_PREFIX =
  /^(?:[a-z]?\d+(?:\.\d+)*|[a-z](?=[\s.、:：])|[一二三四五六七八九十]+(?=[\s.、:：])|[（(][^）)]{1,4}[）)])\s*[.、:：]?\s*/i;

/** 剥掉编号前缀、压平空白，供章节名匹配 */
export function normalizeHeading(heading: string): string {
  return heading.replace(NUMBERING_PREFIX, '').replace(/\s+/g, ' ').trim();
}

/** 解析分块 metadata；不是合法 JSON 时按「无结构信息」处理 */
export function metadataOf(chunk: Pick<RetrievedChunk, 'metadata'>): Partial<ChunkMetadata> {
  try {
    return JSON.parse(chunk.metadata || '{}') as Partial<ChunkMetadata>;
  } catch {
    return {};
  }
}

/**
 * 判断分块属于正文、附录还是结构性非内容部分。
 *
 * 看整条 headingPath 而不只是直接上级标题：`Appendix > A.1 威胁模型`、
 * `参考文献 > 中文文献` 这类嵌套里，属性由最外层的章节决定，子标题本身看不出来。
 */
export function sectionKindOf(chunk: Pick<RetrievedChunk, 'metadata'>): SectionKind {
  const { headingPath, heading } = metadataOf(chunk);
  const path = headingPath?.length ? headingPath : heading ? [heading] : [];
  for (const raw of path) {
    const normalized = normalizeHeading(raw);
    if (BOILERPLATE.test(normalized)) return 'boilerplate';
    if (APPENDIX.test(normalized)) return 'appendix';
  }
  return 'content';
}

/**
 * 章节属性对应的相关度权重。
 *
 * 刻意做成「降权」而不是「剔除」：用户真去问「这篇论文引用了哪些文献」时，参考文献分块
 * 仍然是唯一能回答的内容——此时候选池里本来就只剩它们，权重一致，照样能排上来。
 * 只有在与正文竞争 topK 名额时，它们才会被压下去。
 */
export function sectionWeight(kind: SectionKind): number {
  const { appendixWeight, boilerplateWeight } = config.retrieval;
  if (kind === 'appendix') return appendixWeight;
  if (kind === 'boilerplate') return boilerplateWeight;
  return 1;
}

/** 便捷组合：直接给出某个分块的章节权重 */
export function sectionWeightOf(chunk: Pick<RetrievedChunk, 'metadata'>): number {
  return sectionWeight(sectionKindOf(chunk));
}
