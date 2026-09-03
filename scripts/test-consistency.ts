// 单测：一致性巡检的输出解析。
// 这一层是模型输出与正文标注之间的闸门，两条不变量必须钉死：
//   1. quote 必须在原文里逐字存在——否则会把下划线划到错的地方；
//   2. 说是"与资料冲突"却指不出是哪条资料的，直接丢弃——没有依据的指控比不报更糟。
import { parseConsistencyIssues } from '../src/consistency.js';
import type { RetrievedChunk } from '../src/types.js';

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

const TEXT = '本季度营收同比增长 20%，毛利率维持在 38%。我们把这项指标称为「毛利」。';

const chunks: RetrievedChunk[] = [
  { text: '2024 Q3 营收同比增长 12%。', docId: 'doc-a', filename: '年报.pdf', chunkIndex: 3, metadata: '{}' },
  { text: '毛利率口径见附录。', docId: 'doc-b', filename: '口径说明.md', chunkIndex: 1, metadata: '{}' },
];

section('正常解析');
const ok = parseConsistencyIssues(
  JSON.stringify({
    issues: [
      { quote: '同比增长 20%', message: '年报里写的是 12%，口径对不上', kind: 'conflict', source_ref: 'S1' },
      { quote: '「毛利」', message: '术语表要求统一用「毛利率」', kind: 'glossary' },
    ],
  }),
  TEXT,
  chunks,
);
assert(ok.length === 2, `解析出 2 条问题（实际 ${ok.length}）`);
assert(ok[0].kind === 'conflict', '冲突类被正确识别');
assert(ok[0].source?.docId === 'doc-a', `source_ref S1 解析到第一条资料（${ok[0].source?.docId}）`);
assert(ok[0].source?.filename === '年报.pdf', '来源带上了展示用文件名，用户能直接核对');
assert(ok[1].kind === 'glossary', '术语类被正确识别');
assert(ok[1].source === undefined, '非冲突类不强求来源');

section('模型编造的位置被挡住');
const badQuote = parseConsistencyIssues(
  JSON.stringify({ issues: [{ quote: '这段话里根本没有这句', message: '瞎标的', kind: 'contradiction' }] }),
  TEXT,
  chunks,
);
assert(badQuote.length === 0, 'quote 在原文里找不到时整条丢弃——宁可不标也不能标错地方');

section('没有依据的冲突指控被挡住');
const noRef = parseConsistencyIssues(
  JSON.stringify({ issues: [{ quote: '同比增长 20%', message: '和资料冲突', kind: 'conflict' }] }),
  TEXT,
  chunks,
);
assert(noRef.length === 0, 'conflict 不给 source_ref 时丢弃');

const badRef = parseConsistencyIssues(
  JSON.stringify({ issues: [{ quote: '同比增长 20%', message: '和资料冲突', kind: 'conflict', source_ref: 'S9' }] }),
  TEXT,
  chunks,
);
assert(badRef.length === 0, 'conflict 引用了不存在的资料编号时丢弃');

section('容错');
assert(parseConsistencyIssues('这不是 JSON', TEXT, chunks).length === 0, '非 JSON 输出返回空数组，不抛异常');
assert(parseConsistencyIssues(JSON.stringify({ issues: [] }), TEXT, chunks).length === 0, '空 issues 正常返回');

const fenced = parseConsistencyIssues(
  '```json\n' + JSON.stringify({ issues: [{ quote: '「毛利」', message: '术语不统一', kind: 'glossary' }] }) + '\n```',
  TEXT,
  chunks,
);
assert(fenced.length === 1, '带 ``` 代码围栏的输出能正常解析（模型很爱这么包一层）');

const unknownKind = parseConsistencyIssues(
  JSON.stringify({ issues: [{ quote: '「毛利」', message: '说不清是哪类', kind: '瞎写的类型' }] }),
  TEXT,
  chunks,
);
assert(unknownKind.length === 0, '未知 kind 会落到 conflict 分支，又因为没有 source_ref 而被丢弃');

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log('\n所有断言通过 ✓');
