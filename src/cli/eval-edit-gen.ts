import { logger } from '../logger.js';
import { parseArgs, resolveProject } from '../eval/args.js';
import { editDatasetPathFor, saveEditDataset } from '../eval/editDataset.js';
import { generateEditDataset } from '../eval/editGenerate.js';

const USAGE = `用法: npm run eval:edit-gen -- [--project <id|名称>] [--limit N] [--require-reject-reason] [--out <路径>]

  --project                 目标项目；省略时若本地只有一个项目则用它
  --limit                   最多取多少条已决策提案（默认 500）
  --require-reject-reason   只保留填了拒绝理由的反例（没写理由的 reject 噪声大）
  --out                     数据集写入路径（默认 eval/edits/<projectId>.json）

把用户真实的 Accept / Reject 沉淀成编辑质量基线：Accept 的是正例（回归时应该还能提出等价改动），
Reject 的是反例（回归时不该再犯）。不调用 LLM，纯粹从 proposals / messages 表里捞。`;

async function main(): Promise<void> {
  const { flags, bools } = parseArgs(process.argv.slice(2));
  if (bools.has('help') || bools.has('h')) {
    console.log(USAGE);
    return;
  }

  const project = resolveProject(flags.project);
  const limit = flags.limit ? Number.parseInt(flags.limit, 10) : 500;
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error(`[eval:edit] --limit 必须是正整数，当前值: "${flags.limit}"`);
  }

  const dataset = generateEditDataset({
    projectId: project.id,
    projectName: project.name,
    limit,
    requireRejectReason: bools.has('require-reject-reason'),
  });

  if (dataset.cases.length === 0) {
    logger.warn(
      '[eval:edit] 该项目还没有任何「已 Accept / 已 Reject」的提案，生成不出基线。' +
        '先在编辑器里正常用一段时间，审阅几轮改动之后再回来跑。',
    );
    return;
  }

  const outPath = flags.out ?? editDatasetPathFor(project.id);
  await saveEditDataset(outPath, dataset);

  const positives = dataset.cases.filter((c) => c.verdict === 'accepted').length;
  const negatives = dataset.cases.length - positives;
  logger.info(`[eval:edit] 已生成 ${dataset.cases.length} 条用例（正例 ${positives} / 反例 ${negatives}）-> ${outPath}`);
  console.log('\n用例预览：');
  for (const c of dataset.cases.slice(0, 8)) {
    const tag = c.verdict === 'accepted' ? '✓ 正例' : '✗ 反例';
    console.log(`  ${tag}  ${c.instruction.slice(0, 30)}  →  ${c.replacement.slice(0, 40)}`);
    if (c.rejectReason) console.log(`         拒绝理由：${c.rejectReason}`);
  }
  if (dataset.cases.length > 8) console.log(`  …另有 ${dataset.cases.length - 8} 条`);
  console.log(
    '\n建议人工过一遍再提交：Accept 里混着"懒得改了先收下"的，Reject 里混着"我改主意了"的，' +
      '留着会把噪声算进指标。',
  );
}

main().catch((err) => {
  logger.error(`[eval:edit] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
