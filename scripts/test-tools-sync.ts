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
    blocks,
    selection: null,
    emit: (e) => events.push(e),
    sources: [],
    edits: [],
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

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log('\n所有断言通过 ✓');
