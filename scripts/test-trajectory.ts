// 单测：问答轨迹（append-only 事件日志）的序号、遮蔽语义、JSONL 落盘与读回
// 覆盖场景：seq 单调、shadow 只改 surface 不删事件、多轮追加同一文件、坏行不影响读回
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 轨迹落盘目录固定在 process.cwd()/data/trajectories，import 前先把 cwd 切到临时目录，
// 免得测试往仓库的 data/ 里写垃圾文件
const sandbox = mkdtempSync(join(tmpdir(), 'trajectory-test-'));
process.chdir(sandbox);

const { TrajectoryRecorder, listTrajectories, persistTrajectory, readTrajectory, readTrajectoryRaw, TRAJECTORY_FORMAT_VERSION } =
  await import('../src/agent/trajectory.js');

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

// ============ 1. 序号与旁路 ============
section('事件序号与实时旁路');
const streamed: number[] = [];
const first = new TrajectoryRecorder({ workspace: 'common', onEvent: (e) => streamed.push(e.seq) });
first.record('turn_start', { topK: 5 }, 'log-only');
first.record('user_message', { chars: 3 });
first.record('system_prompt', { chars: 120 });
assert(first.events().map((e) => e.seq).join(',') === '1,2,3', 'seq 从 1 起单调递增');
assert(streamed.join(',') === '1,2,3', '每条事件都实时旁路给了 onEvent');
assert(first.header.version === TRAJECTORY_FORMAT_VERSION, 'header 带上格式版本');
assert(first.header.lineage.reason === 'root', '没有父轮次时血缘是 root');

// ============ 2. 遮蔽：只改 surface，不删事件 ============
section('压缩遮蔽');
const before = first.events().length;
first.record('history_injection', { role: 'user', chars: 10 });
first.record('history_injection', { role: 'assistant', chars: 20 });
first.shadow(4, 4, '超出历史窗口');
const shadowed = first.events().filter((e) => e.surface === 'shadowed');
assert(shadowed.length === 1 && shadowed[0].seq === 4, '区间内的事件被标记为 shadowed');
assert(first.events()[4].surface === 'current', '区间外的事件不受影响');
assert(first.events().length === before + 3, '遮蔽不删除事件，且补记了一条 compaction');
const compaction = first.events().at(-1);
assert(compaction?.type === 'compaction' && compaction.payload.op === 'replace', 'compaction 记录了 replace 操作');
assert(compaction?.surface === 'log-only', 'compaction 本身不进模型上下文');

first.markSeedBoundary();
assert(first.header.seedBoundary === first.lastSeq, 'seed 边界落在标记时的末尾 seq');

// ============ 3. 落盘与读回 ============
section('JSONL 落盘与读回');
persistTrajectory(first.snapshot());
const loaded = readTrajectory(first.header.sessionId);
assert(loaded !== null, '按 sessionId 能读回轨迹');
assert(loaded?.events.length === first.events().length, '事件条数与写入时一致');
assert(loaded?.events[3].surface === 'shadowed', '遮蔽状态被持久化（不是运行期内存态）');
assert(loaded?.header.sessionId === first.header.sessionId, 'header 读回正确');

// ============ 4. 同会话多轮：追加进同一个文件，seq 继续往下走 ============
section('多轮追加');
const second = new TrajectoryRecorder({
  sessionId: first.header.sessionId,
  workspace: 'common',
  parentTurnId: first.turnId,
  startSeq: loaded?.events.at(-1)?.seq ?? 0,
});
second.record('user_message', { chars: 8 });
persistTrajectory(second.snapshot());
const merged = readTrajectory(first.header.sessionId);
assert(second.header.lineage.reason === 'regenerate', '带父轮次时血缘标记为 regenerate');
assert(second.events()[0].seq === first.lastSeq + 1, '第二轮的 seq 接着第一轮往下走');
assert(merged?.events.length === first.events().length + 1, '两轮事件落在同一个文件里');
assert(new Set(merged?.events.map((e) => e.turnId)).size === 2, '同一文件里能区分出两个轮次');
assert((readTrajectoryRaw(first.header.sessionId) ?? '').split('\n').filter(Boolean).length === (merged?.events.length ?? 0) + 1, 'JSONL 行数 = 事件数 + 首行 header');

// ============ 5. 坏行容错 ============
section('坏行容错');
appendFileSync(join(sandbox, 'data', 'trajectories', `${first.header.sessionId}.jsonl`), '{半截写坏的行\n', 'utf8');
const repaired = readTrajectory(first.header.sessionId);
assert(repaired?.events.length === merged?.events.length, '坏行被跳过，其余事件照常读回');

// ============ 6. 列表与非法 id ============
section('列表与入参校验');
const list = listTrajectories();
assert(list.length === 1 && list[0].sessionId === first.header.sessionId, '列表列出了这条轨迹');
assert(list[0].events === repaired?.events.length, '列表里的事件数与实际一致');
let rejected = false;
try {
  readTrajectory('../../etc/passwd');
} catch {
  rejected = true;
}
assert(rejected, '非法 sessionId 被拒绝（防路径穿越）');

rmSync(sandbox, { recursive: true, force: true });

if (failures > 0) {
  console.error(`\n${failures} 个断言失败 ❌`);
  process.exit(1);
}
console.log('\n所有断言通过 ✓');
