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
const { expandWithAdjacentChunks, mergeSearchCandidates } = await import('../src/services/retrieve.js');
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
  ['doc-a#4', 'doc-a#5', 'doc-b#1', 'doc-b#0'],
  '每个主命中只补同文档中相关度更高的相邻块',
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

console.log('RAG 核心状态测试全部通过 ✓');
