// 单测：文档块坐标系（Agent 定位文档的基础）
// 覆盖 scanBlocks / toDocBlocks / selectionInfo / resolveProposal 的定位与漂移兜底
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true });
const g: any = globalThis;
g.window = dom.window;
g.document = dom.window.document;
try { Object.defineProperty(g, 'navigator', { value: dom.window.navigator, configurable: true }); } catch { /* ignore */ }
g.HTMLElement = dom.window.HTMLElement;
g.Node = dom.window.Node;
g.Element = dom.window.Element;
g.SVGElement = (dom.window as any).SVGElement;
g.MutationObserver = dom.window.MutationObserver;
g.getComputedStyle = dom.window.getComputedStyle;
g.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as any;
g.cancelAnimationFrame = (id: number) => clearTimeout(id) as any;
g.DOMRect = dom.window.DOMRect;
g.Range = dom.window.Range;
g.getSelection = () => null;

const { Editor } = await import('@tiptap/core');
const { default: StarterKit } = await import('@tiptap/starter-kit');
const { AiSuggestion, listSuggestions } = await import('../client/editor/ai-suggestion.js');
const { scanBlocks, toDocBlocks, selectionInfo, resolveProposal } = await import('../client/editor/blocks.js');
type EditProposal = import('../client/agent/protocol.js').EditProposal;

let failures = 0;
function assert(cond: any, msg: string): void {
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

const editor = new Editor({
  element: document.getElementById('root')!,
  extensions: [StarterKit, AiSuggestion],
  content:
    '<h1>季度报告</h1>' +
    '<p>本季度营收同比增长 12%，主要来自华东区。</p>' +
    '<p>成本方面，物流费用上升明显。</p>' +
    '<ul><li>华东区贡献 45%</li><li>华南区贡献 30%</li></ul>',
});

function proposal(p: Partial<EditProposal>): EditProposal {
  return {
    id: p.id ?? 'e1',
    kind: p.kind ?? 'replace',
    blockId: p.blockId ?? 0,
    blockText: p.blockText ?? '',
    find: p.find,
    replacement: p.replacement ?? '',
    reason: p.reason ?? '测试',
  };
}

// ============ 1. scanBlocks / toDocBlocks ============
section('块扫描');
const blocks = scanBlocks(editor);
assert(blocks.length === 4, `扫描出 4 个块（实际 ${blocks.length}）`);
assert(blocks[0].type === 'heading' && blocks[0].text === '季度报告', '块 0 是标题');
assert(blocks[1].text.startsWith('本季度营收'), '块 1 是第一段');
assert(blocks[3].type === 'bulletList', '块 3 是列表');
assert(
  blocks.every((b) => editor.state.doc.textBetween(b.from, b.to, '\n').replace(/\n/g, '') === b.text.replace(/\n/g, '')),
  '每个块的 from/to 都能取回自己的正文',
);

const docBlocks = toDocBlocks(editor, blocks);
assert(docBlocks[0].level === 1, '标题块带上了 level');
assert(docBlocks.map((b) => b.id).join(',') === '0,1,2,3', '块序号连续');

// ============ 2. selectionInfo ============
section('选区信息');
assert(selectionInfo(editor) === null, '空选区返回 null');
editor.commands.setTextSelection({ from: blocks[1].from, to: blocks[1].from + 5 });
const sel = selectionInfo(editor);
assert(sel !== null && sel.text === '本季度营收', `选区文本正确（${sel?.text}）`);
assert(sel !== null && sel.blockIds.join(',') === '1', '选区落在块 1');

// ============ 3. resolveProposal：块内精确定位 ============
section('提案定位');
const target = resolveProposal(
  editor,
  proposal({ blockId: 1, blockText: blocks[1].text, find: '12%', replacement: '12.4%' }),
);
assert(target !== null, 'find 命中时可定位');
assert(target !== null && editor.state.doc.textBetween(target.from, target.to, '') === '12%', '定位到的正是 find 片段');
assert(target !== null && target.block_level === false, 'find 定位是行内级');

const whole = resolveProposal(editor, proposal({ blockId: 2, blockText: blocks[2].text, replacement: '改写整段' }));
assert(whole !== null && whole.original === blocks[2].text, '不给 find 时定位整块正文');
assert(whole !== null && whole.block_level === false, '整块替换仍是块内内容级替换');

const missing = resolveProposal(
  editor,
  proposal({ blockId: 1, blockText: blocks[1].text, find: '这段话根本不存在', replacement: 'x' }),
);
assert(missing === null, 'find 找不到时返回 null，而不是猜位置');

const badBlock = resolveProposal(editor, proposal({ blockId: 99, blockText: '不存在的块', replacement: 'x' }));
assert(badBlock === null, '块序号与快照都对不上时返回 null');

// ============ 4. insert / delete 定位 ============
section('insert / delete 定位');
const ins = resolveProposal(editor, proposal({ kind: 'insert', blockId: 0, blockText: blocks[0].text, replacement: '摘要' }));
assert(ins !== null && ins.from === blocks[0].end, 'insert 落在目标块之后');
assert(ins !== null && ins.block_level === true, 'insert 是块级');

const insHead = resolveProposal(editor, proposal({ kind: 'insert', blockId: -1, replacement: '摘要' }));
assert(insHead !== null && insHead.from === 0, 'after_block_id = -1 时插到文档最前面');

const del = resolveProposal(editor, proposal({ kind: 'delete', blockId: 2, blockText: blocks[2].text }));
assert(del !== null && del.from === blocks[2].pos && del.to === blocks[2].end, 'delete 覆盖整个块节点');

// ============ 5. 序号漂移兜底：前面插入新块后仍能按快照找回 ============
section('序号漂移兜底');
const anchor = scanBlocks(editor)[0];
editor.commands.proposeEdit({
  kind: 'insert',
  from: anchor.end,
  to: anchor.end,
  html: '<p>这是被插进来的摘要段落。</p>',
  block: true,
});
assert(scanBlocks(editor).length === 5, '插入后变成 5 个块');

// 提案仍然按旧序号 2 引用「成本方面…」那段，此时它已经漂到序号 3
const drifted = resolveProposal(editor, proposal({ blockId: 2, blockText: blocks[2].text, find: '物流费用', replacement: '仓储费用' }));
assert(drifted !== null, '序号漂移后仍能通过正文快照找回');
assert(
  drifted !== null && editor.state.doc.textBetween(drifted.from, drifted.to, '') === '物流费用',
  '漂移后定位到的仍是正确片段',
);

editor.commands.rejectAllSuggestions();
assert(listSuggestions(editor).length === 0, '清理测试用建议');

// ============ 6. 同一块上的连续提案（真实 Agent 会这么干） ============
section('同块连续提案');
editor.commands.setContent(
  '<h1>季度报告</h1><p>成本方面，物流费用上升明显，环比上涨 8个百分点，须要在四季度重点优化。</p>',
);
const snapshot = scanBlocks(editor)[1].text;

// 第一处：数字格式
const first = resolveProposal(editor, proposal({ blockId: 1, blockText: snapshot, find: '8个百分点', replacement: '8 个百分点' }));
assert(first !== null, '第一处提案可定位');
editor.commands.proposeEdit({ kind: 'replace', from: first!.from, to: first!.to, html: '8 个百分点' });

// 第二处：同一块的另一个片段。此时块正文已混入新文，快照不再等于当前正文
const second = resolveProposal(editor, proposal({ blockId: 1, blockText: snapshot, find: '须要', replacement: '需要' }));
assert(second !== null, '同块第二处提案仍可定位（正文已被上一处改动污染）');
assert(
  second !== null && editor.state.doc.textBetween(second.from, second.to, '') === '须要',
  '第二处定位到的正是「须要」',
);
editor.commands.proposeEdit({ kind: 'replace', from: second!.from, to: second!.to, html: '需要' });
assert(listSuggestions(editor).length === 2, '同块并存 2 条建议');

editor.commands.acceptAllSuggestions();
const finalText = editor.getText();
assert(finalText.includes('8 个百分点'), '采纳后数字格式已修正');
assert(finalText.includes('需要在四季度'), '采纳后错别字已修正');
assert(!finalText.includes('8个百分点，') && !finalText.includes('须要'), '采纳后原文片段已删除');

// 整块替换在正文被改过之后必须拒绝定位（strict）
editor.commands.setContent('<p>甲段。</p><p>乙段。</p>');
const strictProbe = resolveProposal(editor, proposal({ blockId: 1, blockText: '乙段。（旧快照）', replacement: '丙段。' }));
assert(strictProbe === null, '整块替换的快照对不上时拒绝定位');

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log('\n所有断言通过 ✓');
