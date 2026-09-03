// 单测：propose_* 工具调用后 ctx.blocks 是否与"提案已落地"的文档结构保持同步
// 覆盖场景：空文档连续多次 propose_insert 生成整篇内容，序号不能继续指向旧快照
import { executeTool, type ToolContext } from '../src/agent/tools.js';
import type { AgentEvent, DocBlock } from '../src/agent/types.js';

let failures = 0;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error('❌', msg);
    failures++;
  } else {
    console.log('✓', msg);
  }
}
function section(title: string): void {
  console.log(`\n── ${title} ──`);
}

function makeCtx(blocks: DocBlock[]): ToolContext {
  const events: AgentEvent[] = [];
  return {
    projectId: 'test',
    blocks,
    selection: null,
    emit: (e) => events.push(e),
    sources: [],
    edits: [],
    proposedKeys: new Set(),
    searchCache: new Map(),
  };
}

// ============ 1. 空文档：连续两次 propose_insert 生成标题 + 正文 ============
section('空文档连续生成');
const ctx1 = makeCtx([{ id: 0, type: 'paragraph', text: '' }]);

const r1 = await executeTool(
  'propose_insert',
  JSON.stringify({ after_block_id: -1, content: '# 季度报告', reason: '生成标题' }),
  ctx1,
);
assert(r1.ok, `第一次插入成功（${r1.summary}）`);
assert(ctx1.blocks.length === 2, `插入标题后块数变为 2（实际 ${ctx1.blocks.length}）`);
assert(ctx1.blocks[0].type === 'heading' && ctx1.blocks[0].text === '季度报告', '块 0 是新插入的标题');
assert(ctx1.blocks[1].text === '', '原来的空段落被顺移到块 1，正文仍是空的');

// 模型接着想在刚插入的标题（此时应为块 0）之后续写正文——这正是之前失败的路径：
// 若 ctx.blocks 没同步，afterId=0 仍会命中"旧的空段落"而不是新标题
const r2 = await executeTool(
  'propose_insert',
  JSON.stringify({ after_block_id: 0, content: '本季度营收同比增长 12%。', reason: '生成开场段落' }),
  ctx1,
);
assert(r2.ok, `在新标题之后插入正文成功（${r2.summary}）`);
assert(ctx1.blocks.length === 3, `再插入一段后块数变为 3（实际 ${ctx1.blocks.length}）`);
assert(ctx1.blocks[1].text === '本季度营收同比增长 12%。', '新正文落在标题和原空段落之间');
assert(ctx1.blocks[2].text === '', '原来的空段落最终落到块 2');

// ============ 2. propose_replace 之后 ctx.blocks 的正文同步更新 ============
section('replace 同步正文');
const ctx2 = makeCtx([{ id: 0, type: 'paragraph', text: '占位内容' }]);
const r3 = await executeTool(
  'propose_replace',
  JSON.stringify({ block_id: 0, replace: '正式内容', reason: '整块替换' }),
  ctx2,
);
assert(r3.ok, '整块替换成功');
assert(ctx2.blocks[0].text === '正式内容', `ctx.blocks 里的正文同步为新内容（实际「${ctx2.blocks[0].text}」）`);

// 紧接着对同一块做 find 定点替换，find 必须能在"已同步"的正文里找到
const r4 = await executeTool(
  'propose_replace',
  JSON.stringify({ block_id: 0, find: '正式', replace: '最终', reason: '再改一次' }),
  ctx2,
);
assert(r4.ok, `find 命中同步后的正文（${r4.summary}）`);
assert(ctx2.blocks[0].text === '最终内容', 'replace 后正文再次同步');

// ============ 3. propose_delete 之后序号收缩 ============
section('delete 同步序号');
const ctx3 = makeCtx([
  { id: 0, type: 'paragraph', text: 'A' },
  { id: 1, type: 'paragraph', text: 'B' },
  { id: 2, type: 'paragraph', text: 'C' },
]);
const r5 = await executeTool('propose_delete', JSON.stringify({ block_id: 1, reason: '冗余' }), ctx3);
assert(r5.ok, '删除块 1 成功');
assert(ctx3.blocks.length === 2, `删除后块数变为 2（实际 ${ctx3.blocks.length}）`);
assert(ctx3.blocks[0].text === 'A' && ctx3.blocks[1].text === 'C', '剩余块正文正确且序号重新连续');
assert(ctx3.blocks[1].id === 1, '原块 2 收缩为块 1');

// ============ 4. 同一处重复提案会被 proposedKeys 拒绝 ============
// 用 propose_insert 而不是 propose_replace 来验证：replace 的 find 命中检查在同一 find 上
// 天然会先于去重命中（因为第一次替换后 find 文本已经从块正文里消失），不足以证明
// proposedKeys 这条去重路径本身生效；insert 不消耗 find，能确保命中的正是去重分支。
section('提案去重（insert）');
const ctx4 = makeCtx([{ id: 0, type: 'paragraph', text: '正文' }]);
const r6 = await executeTool(
  'propose_insert',
  JSON.stringify({ after_block_id: 0, content: '补充说明一段。', reason: '第一次补充' }),
  ctx4,
);
assert(r6.ok, `第一次插入提案成功（${r6.summary}）`);
const r7 = await executeTool(
  'propose_insert',
  JSON.stringify({ after_block_id: 0, content: '补充说明一段。', reason: '重复补充' }),
  ctx4,
);
assert(!r7.ok, `完全相同的 (afterId, content) 重复提案被 proposedKeys 拒绝（${r7.summary}）`);
assert(ctx4.edits.length === 1, `重复提案没有产出第二条 edit（实际 ${ctx4.edits.length}）`);

// 不同 find 目标同一块——不应被误伤
const ctx5 = makeCtx([{ id: 0, type: 'paragraph', text: '第一句待改。第二句也待改。' }]);
const r8 = await executeTool(
  'propose_replace',
  JSON.stringify({ block_id: 0, find: '第一句待改', replace: '第一句已改', reason: '改进 1' }),
  ctx5,
);
assert(r8.ok, '第一处提案成功');
const r9 = await executeTool(
  'propose_replace',
  JSON.stringify({ block_id: 0, find: '第二句也待改', replace: '第二句已改', reason: '改进 2' }),
  ctx5,
);
assert(r9.ok, `同一块内不同 find 的提案不受去重影响（${r9.summary}）`);

// ============ 5. propose_* 的来源引用（sources） ============
// 引用编号是 ctx.sources 的下标（S1 = 第一条），工具层必须挡住模型编造的编号——
// 静默丢弃会让正文里出现"看着有依据、其实没引用"的改动，比直接报错更糟。
section('提案来源引用');

const ctx6 = makeCtx([{ id: 0, type: 'paragraph', text: '本季度营收持平。' }]);
// 直接塞进 ctx.sources，等价于本轮 search_knowledge 已经召回过这两条（避免测试打网络）
ctx6.sources.push(
  {
    text: '2024 Q3 营收 12.4 亿元，同比增长 12%。',
    docId: 'doc-a',
    filename: '年报.pdf',
    chunkIndex: 3,
    metadata: '{}',
  },
  { text: '毛利率维持在 38% 左右。', docId: 'doc-b', filename: '简报.md', chunkIndex: 0, metadata: '{}' },
);

const okCite = await executeTool(
  'propose_replace',
  JSON.stringify({
    block_id: 0,
    find: '营收持平',
    replace: '营收同比增长 12%',
    reason: '与知识库口径不一致',
    sources: ['S1'],
  }),
  ctx6,
);
assert(okCite.ok, `带合法来源编号的提案成功（${okCite.summary}）`);
assert(okCite.summary.includes('依据 S1'), 'trace 摘要里标出了依据的来源编号');
const cited = ctx6.edits[0]?.sources;
assert(cited?.length === 1, `提案带上了 1 条来源（实际 ${cited?.length ?? 0}）`);
assert(cited?.[0]?.docId === 'doc-a', `来源解析到正确的 docId（${cited?.[0]?.docId}）`);
assert(cited?.[0]?.chunkIndex === 3, '来源解析到正确的 chunkIndex');
assert(cited?.[0]?.snippet.includes('同比增长 12%'), '来源带上了可展示的原文片段');

// 编造一个本轮没检索到的编号：必须失败，且把可用编号回填给模型自纠
const badCite = await executeTool(
  'propose_replace',
  JSON.stringify({ block_id: 0, replace: '营收大幅增长', reason: '编造依据', sources: ['S9'] }),
  ctx6,
);
assert(!badCite.ok, '编造的来源编号被拒绝');
assert(badCite.content.includes('S1') && badCite.content.includes('年报.pdf'), '错误信息里列出了本轮可用的来源编号');
assert(ctx6.edits.length === 1, `被拒绝的提案没有产出 edit（实际 ${ctx6.edits.length} 条）`);

// 引用失败不能占用去重名额：模型把编号改对后，同一处还应该能重新提案
const retry = await executeTool(
  'propose_replace',
  JSON.stringify({ block_id: 0, replace: '营收大幅增长', reason: '改用正确编号', sources: ['S2'] }),
  ctx6,
);
assert(retry.ok, `纠正编号后同一处可以重新提案（${retry.summary}）`);
assert(ctx6.edits[1]?.sources?.[0]?.docId === 'doc-b', 'S2 解析到第二条来源');

// 没有资料依据的纯润色：省略 sources 是合法的，不该被强制要求
const noCite = await executeTool(
  'propose_insert',
  JSON.stringify({ after_block_id: 0, content: '（完）', reason: '补收尾', sources: [] }),
  ctx6,
);
assert(noCite.ok, '省略 / 传空 sources 的提案照常成功');
assert(ctx6.edits[2]?.sources === undefined, '空 sources 不会在提案上留下空数组');

// ============ 6. excludeTools：评测回放绝不能留下痕迹 ============
// 只在工具定义里藏起来是不够的——模型可能凭记忆编出这个名字直接调，
// 所以执行入口必须再挡一次，否则跑一次评测就往长期记忆里塞一堆假偏好。
section('工具禁用闸门');

const { toolsForRequest } = await import('../src/agent/tools.js');

const allNames = toolsForRequest('agent').map((t) => t.function.name);
assert(allNames.includes('remember_preference'), '默认情况下 remember_preference 是暴露的');

const trimmed = toolsForRequest('agent', null, ['remember_preference']).map((t) => t.function.name);
assert(!trimmed.includes('remember_preference'), '被禁用的工具不再出现在工具定义里');
assert(trimmed.length === allNames.length - 1, `只少了这一个工具（${allNames.length} → ${trimmed.length}）`);

const ctx7 = makeCtx([{ id: 0, type: 'paragraph', text: '正文' }]);
const blocked = await executeTool(
  'remember_preference',
  JSON.stringify({ content: '用户喜欢口语化' }),
  ctx7,
  'agent',
  null,
  ['remember_preference'],
);
assert(!blocked.ok, '模型硬调被禁用的工具时执行入口挡住了');
assert(blocked.content.includes('被禁用'), `错误信息说清了原因（${blocked.summary}）`);

// 禁用一个工具不该误伤其他工具
const stillWorks = await executeTool(
  'propose_replace',
  JSON.stringify({ block_id: 0, replace: '新正文', reason: '测试' }),
  ctx7,
  'agent',
  null,
  ['remember_preference'],
);
assert(stillWorks.ok, '禁用名单之外的工具照常可用');

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log('\n所有断言通过 ✓');
