import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'rag-core-test-'));
process.env.SQLITE_PATH = join(dir, 'app.db');
process.env.EMBEDDING_BASE_URL ||= 'http://embedding.test/v1';
process.env.EMBEDDING_MODEL ||= 'test-embedding';
process.env.LLM_BASE_URL ||= 'http://llm.test/v1';
process.env.LLM_MODEL ||= 'test-llm';
process.env.COMMON_PROJECT_FALLBACK = 'false';

const { chunkMarkdown } = await import('../src/chunker.js');
const { expandWithAdjacentChunks, mergeSearchCandidates, relevanceFloor } = await import('../src/services/retrieve.js');
const { stripFilenameMentions } = await import('../src/services/filenameScope.js');
const { sectionKindOf, sectionWeightOf } = await import('../src/services/sections.js');
const { selectWithinBudget } = await import('../src/services/globalContext.js');
const { judgeCase } = await import('../src/eval/metrics.js');
const { explicitSourceScope, readScope } = await import('../src/services/weaviate.js');
const {
  addProjectSource,
  addGlossaryTerm,
  appendMessage,
  commitDocumentVersion,
  createDocumentSnapshot,
  createProject,
  createSession,
  deleteProject,
  getCompletionStats,
  getStyleGuide,
  initDb,
  listDocumentSnapshots,
  listGlossaryTerms,
  listMessages,
  listProjectSources,
  recordCompletionEvent,
  setStyleGuide,
  setProjectSourceEnabled,
  upsertDocument,
} = await import('../src/services/db.js');

assert.throws(
  () => chunkMarkdown('这是一个足够长的测试段落。', { chunkSize: 10, overlap: 10 }),
  /无效分块参数/,
  'overlap >= chunkSize 必须快速失败，不能进入死循环',
);
const { cleanTextLayer } = await import('../src/services/pdftotext.js');

// PDF 文字层的清洗边界：outline.ts 靠缩进认表格、靠空行认无编号标题，chunker 靠换页符定页码。
// 这三样任意一样被清掉，分块的 heading / page 元数据就全错了。
const layerRaw = [
  '# 概述',
  '',
  '    正文第一段。',
  '',
  '        指标   单位   阈值',
  '        是     是     是',
  '3',
  '\f第 2 页正文',
  '',
  '        指标   单位   阈值',
  '        是     是     是',
].join('\n');
const layerClean = cleanTextLayer(layerRaw);
assert.ok(layerClean.includes('\f'), '文字层清洗必须保留换页符，否则分块拿不到页码');
assert.ok(layerClean.includes('    正文第一段。'), '文字层清洗必须保留行首缩进，否则表格/代码块识别失效');
assert.ok(/\n\n/.test(layerClean), '文字层清洗必须保留空行，否则无编号标题（摘要/结论）认不出来');
assert.equal(
  layerClean.split('指标   单位   阈值').length - 1,
  2,
  '跨页重复的表头是正文而不是噪声，不能被全局去重删掉',
);
assert.ok(!/^3$/m.test(layerClean), '纯页码行应被剔除');

// 长章节跨页时，每个分块记的是它自己起始那一页，而不是整章的起始页
const pagedChunks = chunkMarkdown(
  `# 章节\n${'甲'.repeat(60)}。\n\f${'乙'.repeat(60)}。\n\f${'丙'.repeat(60)}。`,
  { chunkSize: 70, overlap: 10 },
);
const pagedNumbers = pagedChunks.map((c) => JSON.parse(c.metadata).page as number);
assert.deepEqual([...new Set(pagedNumbers)], [1, 2, 3], '跨页的长章节里，分块页码要跟着内容走，而不是整章都记起始页');
assert.ok(
  pagedNumbers.every((page, i) => i === 0 || page >= pagedNumbers[i - 1]),
  '分块顺序与页码顺序必须一致',
);

assert.deepEqual(readScope('project-a'), ['project-a'], '关闭公共库 fallback 后不应隐式全库检索');
assert.deepEqual(
  explicitSourceScope('project-a'),
  ['project-a', 'common'],
  '关闭 fallback 后，用户明确挂载的公共来源仍必须可检索',
);

const candidate = (docId: string, chunkIndex: number, retrievalRelevance: number) => ({
  text: `${docId}-${chunkIndex}`,
  docId,
  filename: `${docId}.md`,
  chunkIndex,
  metadata: '{}',
  retrievalRelevance,
});
const primary = [candidate('doc-a', 4, 0.9), candidate('doc-b', 1, 0.8)];
const expanded = expandWithAdjacentChunks(
  primary,
  [
    ...primary,
    candidate('doc-a', 3, 0.4),
    candidate('doc-a', 5, 0.7),
    candidate('doc-b', 0, 0.6),
    candidate('doc-c', 5, 1),
  ],
  4,
);
assert.deepEqual(
  expanded.map((chunk) => `${chunk.docId}#${chunk.chunkIndex}`),
  ['doc-a#4', 'doc-b#1', 'doc-a#5', 'doc-b#0'],
  '每个主命中只补同文档中相关度更高的相邻块，且主命中一律排在补进来的邻块之前',
);
assert.equal(new Set(expanded.map((chunk) => `${chunk.docId}#${chunk.chunkIndex}`)).size, expanded.length, '扩展结果不得重复');
assert.equal(expandWithAdjacentChunks(primary, [candidate('doc-a', 3, 1)], 1).length, 1, '扩展结果严格服从 topK');
assert.deepEqual(expandWithAdjacentChunks(primary, [], 0), [], '非正 topK 不返回结果');
const merged = mergeSearchCandidates([
  candidate('doc-a', 1, 0.2),
  candidate('doc-a', 1, 0.8),
  candidate('doc-a', 2, 0.5),
  candidate('doc-a', 0, 0.9),
]);
assert.deepEqual(
  merged.map((chunk) => `${chunk.chunkIndex}:${chunk.retrievalRelevance}`),
  ['0:0.9', '1:0.8', '2:0.5'],
  '原始查询与改写查询的召回并集按文档和块去重、保留更高相关度并排序',
);

initDb();
createProject('project-a', '项目 A');
upsertDocument('local-v1', 'project-a', '主文档.md', 1);
let refs = listProjectSources('project-a');
assert.deepEqual(refs.map((r) => r.docId), ['local-v1'], '项目内已有文档会自动成为可控来源');

upsertDocument('common-v1', 'common', '共享规范.md', 1);
addProjectSource('project-a', 'common-v1', 'common');
assert.equal(setProjectSourceEnabled('project-a', 'common-v1', false), true);
refs = listProjectSources('project-a');
assert.equal(refs.find((r) => r.docId === 'common-v1')?.enabled, false, '共享来源启停状态持久化');

const session = createSession('session-a', 'project-a');
appendMessage(session.id, 'assistant', '引用回答', 'turn-a', [
  {
    text: '旧版本片段',
    docId: 'common-v1',
    filename: '共享规范.md',
    chunkIndex: 0,
    metadata: '{}',
    sourceProjectId: 'common',
    sourceVersion: 1,
  },
]);

commitDocumentVersion('common-v2', 'common', '共享规范.md', 2, 'common-v1');
refs = listProjectSources('project-a');
const migrated = refs.find((r) => r.docId === 'common-v2');
assert.ok(migrated, '公共来源更新后项目挂载会迁移到新 docId');
assert.equal(migrated.enabled, false, '迁移后保留用户的禁用选择');
assert.equal(refs.some((r) => r.docId === 'common-v1'), false, '旧 docId 挂载被清理');

const restored = listMessages(session.id);
assert.equal(restored[0]?.sources[0]?.stale, true, '历史引用在来源更新后标记为 stale');

createDocumentSnapshot('project-a', { html: '<p>版本正文</p>' }, '删除测试');
recordCompletionEvent('project-a', 'shown', true);
setStyleGuide('project-a', '正式语气');
addGlossaryTerm('term-a', 'project-a', 'RAG', '检索增强生成');
deleteProject('project-a');
assert.deepEqual(listDocumentSnapshots('project-a'), [], '删除项目时同步清理正文快照');
assert.deepEqual(getCompletionStats('project-a', 0), { shown: 0, accepted: 0, dismissed: 0, acceptanceRate: 0 }, '删除项目时同步清理续写埋点');
assert.equal(getStyleGuide('project-a'), '', '删除项目时同步清理写作风格');
assert.deepEqual(listGlossaryTerms('project-a'), [], '删除项目时同步清理术语表');

// ---- 文件名片段剔除：命中文件名只用于收窄范围，不该继续污染检索式 ----
const arxivMatch = [{ docId: 'd1', filename: '2608.09867v1.pdf', matched: '2608.09867v1' }];
assert.equal(
  stripFilenameMentions('《2608.09867v1.pdf》里有哪些关键结论?', arxivMatch),
  '里有哪些关键结论?',
  '文件名、后缀与包裹它的书名号一并剔除',
);
assert.equal(
  stripFilenameMentions('arXiv:2608.09867v1 关键结论', arxivMatch),
  'arXiv: 关键结论',
  '改写后被补成 arXiv 形式的编号同样剔除',
);
assert.equal(
  stripFilenameMentions('2608.09867v1.pdf', arxivMatch),
  '2608.09867v1.pdf',
  'query 只有文件名时无从剥起，退回原文',
);
assert.equal(stripFilenameMentions('这篇论文的结论', []), '这篇论文的结论', '没有文件名命中就原样返回');

// ---- 相关度阈值按检索模式换算 ----
const pool = [{ text: '', docId: 'd', filename: '', chunkIndex: 0, metadata: '', score: 0.02 }];
assert.equal(relevanceFloor('vector', 0.05, pool), 0.05, 'vector 模式用绝对阈值');
assert.equal(
  relevanceFloor('hybrid', 0.05, pool),
  0.001,
  'hybrid 模式的融合分只有相对意义，阈值按最佳候选折算，避免整批误杀',
);
assert.equal(relevanceFloor('hybrid', 0.05, []), 0, '没有候选时不至于抛错');

// ---- 章节属性识别：附录/参考文献不该按分块数比例挤占 topK ----
const chunkWith = (headingPath: string[], text = 'x') => ({
  text,
  docId: 'd',
  filename: '',
  chunkIndex: 0,
  metadata: JSON.stringify({ heading: headingPath.at(-1) ?? '', headingPath }),
});
assert.equal(sectionKindOf(chunkWith(['6 Conclusion'])), 'content', '带编号的正文章节');
assert.equal(sectionKindOf(chunkWith(['五、语料加工和清洗'])), 'content', '中文公文编号的正文章节');
assert.equal(sectionKindOf(chunkWith(['References'])), 'boilerplate', '参考文献属结构性非内容');
assert.equal(sectionKindOf(chunkWith(['参考文献'])), 'boilerplate', '中文参考文献同样识别');
assert.equal(sectionKindOf(chunkWith(['Appendix'])), 'appendix', '附录单独一档');
assert.equal(
  sectionKindOf(chunkWith(['Appendix', 'A.1 威胁模型'])),
  'appendix',
  '属性由最外层章节决定，子标题本身看不出来',
);
assert.equal(sectionKindOf(chunkWith([])), 'content', '没有标题信息时按正文处理，不误伤');
assert.equal(sectionKindOf({ metadata: '不是 JSON' }), 'content', 'metadata 损坏时按正文处理');
assert.ok(
  sectionWeightOf(chunkWith(['1 Introduction'])) > sectionWeightOf(chunkWith(['Appendix'])) &&
    sectionWeightOf(chunkWith(['Appendix'])) > sectionWeightOf(chunkWith(['References'])),
  '权重次序：正文 > 附录 > 参考文献',
);

// ---- 全局上下文：预算内按章节优先级挑，最终仍按原文顺序返回 ----
const doc = [
  { ...chunkWith(['Abstract'], 'a'.repeat(10)), chunkIndex: 0 },
  { ...chunkWith(['2 方法'], 'b'.repeat(10)), chunkIndex: 1 },
  { ...chunkWith(['References'], 'c'.repeat(10)), chunkIndex: 2 },
  { ...chunkWith(['9 结论'], 'd'.repeat(10)), chunkIndex: 3 },
];
assert.deepEqual(
  selectWithinBudget(doc, 20).map((c) => c.chunkIndex),
  [0, 3],
  '预算只够两块时，摘要与结论优先于正文中段和参考文献',
);
assert.deepEqual(
  selectWithinBudget(doc, 40).map((c) => c.chunkIndex),
  [0, 1, 2, 3],
  '预算充足时全收，且按 chunkIndex 还原阅读顺序',
);
assert.deepEqual(selectWithinBudget(doc, 5), [], '预算装不下任何一块时返回空，由调用方退回普通检索');

// ---- 评测判定：全局性问题按「覆盖」判，普通问题按「名次」判 ----
const evalChunk = (chunkIndex: number, text: string) => ({
  text,
  docId: 'doc-1',
  filename: 'a.pdf',
  chunkIndex,
  metadata: '',
});
const globalCase = {
  id: 'g1',
  query: '这篇论文有哪些关键结论？',
  goldAll: [
    { docId: 'doc-1', chunkIndex: 1 },
    { docId: 'doc-1', chunkIndex: 9 },
  ],
  expectStrategy: 'outline' as const,
};
const outlineTrace = {
  rewrittenQuery: '',
  searchMode: 'hybrid' as const,
  topK: 5,
  candidates: 3,
  reranked: false,
  filenameMatched: 1,
  dropped: 0,
  hits: 3,
  retrieveMs: 1,
  strategy: 'outline' as const,
};
const covered = judgeCase(globalCase, [evalChunk(1, 'a'), evalChunk(5, 'b'), evalChunk(9, 'c')], outlineTrace);
assert.equal(covered.hit, true, '要求的分块全部召回即算命中');
assert.equal(covered.rank, null, '覆盖型用例不产生名次');
assert.deepEqual(covered.coverage, { covered: 2, total: 2 }, '覆盖数如实记录');

const partial = judgeCase(globalCase, [evalChunk(1, 'a'), evalChunk(5, 'b')], outlineTrace);
assert.equal(partial.hit, false, '少召回一块就算未命中');
assert.deepEqual(partial.coverage, { covered: 1, total: 2 }, '部分覆盖也要记下来，便于看差多少');

const wrongStrategy = judgeCase(globalCase, [evalChunk(1, 'a'), evalChunk(9, 'c')], {
  ...outlineTrace,
  strategy: 'search',
});
assert.equal(wrongStrategy.hit, false, '内容碰巧都召回了，但检索策略与预期不符，仍算未命中');
assert.equal(wrongStrategy.strategyOk, false, '策略不符要单独标出来，便于区分是策略问题还是召回问题');

const rankedCase = { id: 'r1', query: '负责人是谁？', gold: { docId: 'doc-1', chunkIndex: 5 } };
const rankedResult = judgeCase(rankedCase, [evalChunk(1, 'a'), evalChunk(5, 'b')]);
assert.equal(rankedResult.rank, 2, '名次型用例仍按 Top-K 里第一个命中的位置计名次');
assert.equal(rankedResult.coverage, undefined, '名次型用例不产生覆盖率');
assert.equal(rankedResult.strategyOk, undefined, '没声明 expectStrategy 就不做策略断言');

console.log('RAG 核心状态测试全部通过 ✓');
