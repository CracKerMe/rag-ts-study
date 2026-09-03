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
  isSourceStale,
  saveProposal,
  decideProposal,
  createJob,
  getJob,
  listJobs,
  markJobRunning,
  finishJob,
  cancelQueuedJob,
  markInterruptedJobs,
  addMemory,
  recentMemories,
  listAllMemories,
  recordTokenUsage,
  getTokenUsage,
  getTokenUsageByModel,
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

// 正文里的引用角标复用同一条判定（会话来源快照与句子级角标是同一问题的两种粒度）
assert.equal(
  isSourceStale('common', 'common-v1', 1),
  true,
  '来源被新版本取代后，依据它的引用判定为过期',
);
assert.equal(
  isSourceStale('common', 'common-v2', 2),
  false,
  '来源仍是当初那一版时不算过期',
);
assert.equal(
  isSourceStale('common', '从来没有过的-docId', 1),
  true,
  '来源文档已不存在同样算过期——引用指向了一份查不到的资料',
);
// 同一 docId 原地抬版本（改了分块逻辑重新入库，内容哈希没变）也要能认出来
upsertDocument('local-v1', 'project-a', '主文档.md', 2);
assert.equal(
  isSourceStale('project-a', 'local-v1', 1),
  true,
  '同一 docId 原地抬版本后，旧版本的引用判定为过期',
);
assert.equal(isSourceStale('project-a', 'local-v1', 2), false, '抬版本后按新版本引用的不受影响');

// ---------- 编辑质量评测集：只有"人已经表过态"的提案才配当基线 ----------
const { generateEditDataset } = await import('../src/eval/editGenerate.js');

const evalSession = createSession('session-eval', 'project-a');
appendMessage(evalSession.id, 'user', '把营收口径改成与年报一致', 'turn-1');
saveProposal(evalSession.id, 'turn-1', {
  id: 'prop-accepted',
  kind: 'replace',
  blockId: 0,
  blockText: '本季度营收持平。',
  find: '营收持平',
  replacement: '营收同比增长 12%',
  reason: '与知识库口径不一致',
});
appendMessage(evalSession.id, 'user', '这段再润色一下', 'turn-2');
saveProposal(evalSession.id, 'turn-2', {
  id: 'prop-rejected',
  kind: 'replace',
  blockId: 1,
  blockText: '这事儿基本上就这样了。',
  find: '这事儿基本上就这样了',
  replacement: '此事已基本确定',
  reason: '书面语更正式',
});
appendMessage(evalSession.id, 'user', '还没决定的那条', 'turn-3');
saveProposal(evalSession.id, 'turn-3', {
  id: 'prop-pending',
  kind: 'replace',
  blockId: 2,
  blockText: '待定内容。',
  replacement: '已定内容',
  reason: '随手一提',
});
// 没有对应用户消息的提案：题目的输入丢了，回放无从谈起
saveProposal(evalSession.id, 'turn-orphan', {
  id: 'prop-orphan',
  kind: 'replace',
  blockId: 3,
  blockText: '孤儿提案。',
  replacement: '改过的孤儿提案',
  reason: '没有对应指令',
});

decideProposal('prop-accepted', 'accepted');
decideProposal('prop-rejected', 'rejected', '这份文档就是要口语，别改成书面语');
decideProposal('prop-orphan', 'accepted');

const editSet = generateEditDataset({ projectId: 'project-a', projectName: '项目 A' });
const editIds = editSet.cases.map((c) => c.id).sort();
assert.deepEqual(
  editIds,
  ['prop-accepted', 'prop-rejected'],
  '只有「已决策且能追溯到用户指令」的提案进入基线（pending 与孤儿提案都被排除）',
);

const positive = editSet.cases.find((c) => c.id === 'prop-accepted');
assert.equal(positive?.verdict, 'accepted', 'Accept 的提案沉淀为正例');
assert.equal(positive?.instruction, '把营收口径改成与年报一致', '正例带上了当初那轮的用户指令');
assert.equal(positive?.blockText, '本季度营收持平。', '正例带上了原文块，回放时据此重建载体');

const negative = editSet.cases.find((c) => c.id === 'prop-rejected');
assert.equal(negative?.verdict, 'rejected', 'Reject 的提案沉淀为反例');
assert.equal(
  negative?.rejectReason,
  '这份文档就是要口语，别改成书面语',
  '反例带上了拒绝理由——它是反例里信息量最大的部分',
);

// 没写拒绝理由的 reject 常常只是"我改主意了"，可以选择性剔除
decideProposal('prop-rejected', 'rejected');
const strict = generateEditDataset({ projectId: 'project-a', requireRejectReason: true });
assert.deepEqual(
  strict.cases.map((c) => c.id),
  ['prop-accepted'],
  '--require-reject-reason 会剔掉没写理由的反例',
);

// ---------- 额度记账 ----------
// 轨迹里早就有耗时，缺的是花了多少。上游网关不返回 usage 时这里根本不会被调用，
// 面板要显示"暂无数据"而不是把 0 当成"没花钱"——所以空态必须是干净的零值而不是 null。
const emptyUsage = getTokenUsage('project-a');
assert.equal(emptyUsage.calls, 0, '没有记录时调用数为 0');
assert.equal(emptyUsage.totalTokens, 0, '没有记录时 token 数是 0 而不是 null（SUM 在空集上返回 null）');

recordTokenUsage('project-a', 'agent', 'gpt-4', 1000, 200);
recordTokenUsage('project-a', 'job', 'gpt-4', 3000, 500);
recordTokenUsage('project-a', 'agent', 'gpt-4-mini', 100, 50);
recordTokenUsage('project-a', 'agent', 'gpt-4', 0, 0); // 上游给了 usage 但全是 0，不该占一条记录

const usage = getTokenUsage('project-a');
assert.equal(usage.calls, 3, `全零的那条不入账（实际 ${usage.calls} 条）`);
assert.equal(usage.promptTokens, 4100, '输入 token 累计正确');
assert.equal(usage.completionTokens, 750, '输出 token 累计正确');
assert.equal(usage.totalTokens, 4850, '总量是输入 + 输出');

const byModel = getTokenUsageByModel('project-a');
assert.equal(byModel.length, 2, '按模型分组');
assert.equal(byModel[0].model, 'gpt-4', '按用量降序，主模型排前面');
assert.equal(byModel[0].totalTokens, 4700, '主模型的用量把前台与后台任务合并计算');

// ---------- 记忆的项目隔离 ----------
// 此前 recentMemories() 是全库共享的：在 A 项目学到的"这份文档要口语"，
// 会原样注入到 B 项目的每一轮系统提示词里。
createProject('project-b', '项目 B');
addMemory('agent_note', 'A 项目：术语统一用「用户」', 'project-a');
addMemory('agent_note', 'B 项目：正文一律用口语', 'project-b');
addMemory('agent_note', '没有归属的老记忆');  // 模拟项目隔离上线前写下的数据

const memA = recentMemories('project-a').map((m) => m.content);
assert.ok(memA.some((c) => c.includes('A 项目')), '项目 A 能看到自己的记忆');
assert.ok(!memA.some((c) => c.includes('B 项目')), '项目 A 看不到项目 B 的记忆——不会串味');
assert.ok(memA.some((c) => c.includes('没有归属')), '无归属的老记忆仍对所有项目生效（无从判断该归给谁，静默丢弃等于抹掉用户教过的东西）');

const memB = recentMemories('project-b').map((m) => m.content);
assert.ok(memB.some((c) => c.includes('B 项目')), '项目 B 能看到自己的记忆');
assert.ok(!memB.some((c) => c.includes('A 项目')), '反向也不串');

assert.equal(recentMemories().length, 3, '不传项目时仍返回全部，供总览用');
assert.equal(listAllMemories('project-b').length, 2, 'listAllMemories 同样按项目收窄（自己的 + 全局的）');

// ---------- 按文档办事：list_sources / read_source ----------
// 在此之前 Agent 完全看不见"项目里有哪些文档"，只能盲搜关键词——
// 这一条空白同时挡住了「这两版有什么差异」和「从这几份里各抽一组字段」这两类活。
const { executeTool: runTool } = await import('../src/agent/tools.js');

function toolCtx(projectId: string, enabledSources?: string[]) {
  return {
    projectId,
    blocks: [{ id: 0, type: 'paragraph', text: '正文' }],
    selection: null,
    emit: () => {},
    sources: [],
    edits: [],
    enabledSources,
    proposedKeys: new Set<string>(),
    searchCache: new Map(),
  };
}

upsertDocument('doc-x', 'project-a', '季度报告.pdf', 3);
upsertDocument('doc-y', 'project-a', '术语表.md', 1);

const listed = await runTool('list_sources', '{}', toolCtx('project-a'));
assert.ok(listed.ok, 'list_sources 调用成功');
assert.ok(listed.content.includes('季度报告.pdf'), 'list_sources 列出了项目文档');
assert.ok(listed.content.includes('术语表.md'), 'list_sources 列出了全部文档');
assert.ok(listed.content.includes('D1'), '文档带上了可点名的短编号');
assert.ok(listed.content.includes('版本 3'), '列表里带上版本号，模型能看出哪份更新过');

// 用户在「来源」面板关掉的文档，这里也不该被列出来——否则 Agent 会去读用户明确排除的资料
const scoped = await runTool('list_sources', '{}', toolCtx('project-a', ['doc-y']));
assert.ok(scoped.content.includes('术语表.md'), '收窄后仍列出启用的来源');
assert.ok(!scoped.content.includes('季度报告.pdf'), '被禁用的来源不出现在列表里');

const none = await runTool('list_sources', '{}', toolCtx('project-a', []));
assert.ok(none.ok, '一个来源都没启用时不算错误');
assert.ok(none.content.includes('一个文档都没启用'), '而是明确提示用户去启用');

// 点名一个不存在的文档：不能静默失败，要把可选项回填给模型自纠（同 propose_replace 的 find 那套）
const missing = await runTool('read_source', JSON.stringify({ source: '不存在的文件' }), toolCtx('project-a'));
assert.equal(missing.ok, false, '找不到来源时报错');
assert.ok(missing.content.includes('季度报告.pdf'), '错误信息里列出了当前可用的文档，让模型自己改对');

// ---------- 后台作业：状态机与启动恢复 ----------
const jobBlocks = [{ id: 0, type: 'paragraph', text: '待改写的正文。' }];
const jobSession = createSession('sess-job', 'project-a');
const job = createJob('job-1', 'project-a', jobSession.id, '按新术语表对齐全文', jobBlocks);
assert.equal(job.status, 'queued', '新建任务处于排队状态');
assert.deepEqual(
  getJob('job-1')?.blocks,
  jobBlocks,
  '正文块快照原样存下——任务跑完时正文可能已被改过，提案要靠快照回落',
);

markJobRunning('job-1');
assert.equal(getJob('job-1')?.status, 'running', '开跑后状态转为 running');
assert.ok((getJob('job-1')?.startedAt ?? 0) > 0, '记下了开始时间');

finishJob('job-1', 'done', { steps: 4, edits: 7 });
const done = getJob('job-1');
assert.equal(done?.status, 'done', '完成后状态转为 done');
assert.equal(done?.edits, 7, '记下了产出多少处提案');
assert.ok((done?.finishedAt ?? 0) > 0, '记下了结束时间');

// 排队中的任务可以直接取消；已经跑完的不该被"取消"改写状态
const queued = createJob('job-2', 'project-a', jobSession.id, '排队中的任务', jobBlocks);
assert.equal(queued.status, 'queued', '第二个任务排队中');
assert.equal(cancelQueuedJob('job-2'), true, '排队中的任务可以取消');
assert.equal(getJob('job-2')?.status, 'cancelled', '取消后状态正确');
assert.equal(cancelQueuedJob('job-1'), false, '已经跑完的任务不会被取消操作改写');
assert.equal(getJob('job-1')?.status, 'done', 'done 状态未被污染');

// 进程重启：残留的 running / queued 一律标成 interrupted，刻意不自动续跑
createJob('job-3', 'project-a', jobSession.id, '重启时还在排队', jobBlocks);
markJobRunning('job-3');
createJob('job-4', 'project-a', jobSession.id, '重启时还没轮到', jobBlocks);
assert.equal(markInterruptedJobs(), 2, '启动恢复扫到 2 个残留任务');
assert.equal(getJob('job-3')?.status, 'interrupted', '正在跑的被标成已中断');
assert.equal(getJob('job-4')?.status, 'interrupted', '还在排队的也被标成已中断');
assert.equal(getJob('job-1')?.status, 'done', '启动恢复不碰已经结束的任务');

const jobList = listJobs('project-a');
assert.equal(jobList.length, 4, `任务列表返回全部 4 条（实际 ${jobList.length}）`);
assert.ok(
  jobList[0].createdAt >= jobList[jobList.length - 1].createdAt,
  '任务列表按创建时间倒序——最近发起的排在最前',
);

createDocumentSnapshot('project-a', { html: '<p>版本正文</p>' }, '删除测试');
recordCompletionEvent('project-a', 'shown', true);
setStyleGuide('project-a', '正式语气');
addGlossaryTerm('term-a', 'project-a', 'RAG', '检索增强生成');
deleteProject('project-a');
assert.deepEqual(listDocumentSnapshots('project-a'), [], '删除项目时同步清理正文快照');
assert.deepEqual(listJobs('project-a'), [], '删除项目时同步清理后台任务');
assert.ok(
  !listAllMemories().some((m) => m.content.includes('A 项目')),
  '删除项目时清掉它的记忆',
);
assert.ok(
  listAllMemories().some((m) => m.content.includes('没有归属')),
  '但不碰无归属的全局记忆',
);
assert.equal(getTokenUsage('project-a').calls, 0, '删除项目时同步清理额度记录');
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
