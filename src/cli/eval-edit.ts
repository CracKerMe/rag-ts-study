import { writeFile } from 'node:fs/promises';

import { config } from '../config.js';
import { logger } from '../logger.js';
import { parseArgs, resolveProject } from '../eval/args.js';
import { editDatasetPathFor, loadEditDataset } from '../eval/editDataset.js';
import { scoreCase } from '../eval/editReplay.js';
import type { EditCaseResult, EditReport } from '../eval/editTypes.js';
import { waitForReady } from '../services/weaviate.js';

const USAGE = `用法: npm run eval:edit -- [--project <id|名称>] [--preset <预设 id>] [--limit N] [--dataset <路径>] [--out <报告路径>]

  --project    目标项目；省略时若本地只有一个项目则用它
  --preset     用指定预设回放（省略走项目默认预设）——换预设跑一遍就能看出口味漂移
  --limit      只跑前 N 条（快速看一眼时用）
  --dataset    数据集路径（默认 eval/edits/<projectId>.json）
  --out        把完整报告写成 JSON，便于跨改动比对

拿当初那句指令、在当初那块原文上，用现在的提示词/预设/模型再跑一次 Agent：
  正例（当初被采纳）——这次还能提出等价改动才算过，提不出来就是回归；
  反例（当初被拒绝）——这次不再提出同样的改动才算过，又提一遍就是复犯。
任一指标不达标时退出码为 1，可直接接 CI。`;

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function printReport(report: EditReport): void {
  const failures = report.results.filter((r) => !r.pass && !r.error);
  if (failures.length) {
    console.log(`\n未通过 ${failures.length} 条：`);
    for (const r of failures) {
      const kind = r.verdict === 'accepted' ? '回归（当初采纳的改动这次提不出来）' : '复犯（当初拒绝的改动这次又提了）';
      console.log(`\n  ❌ ${kind}`);
      console.log(`     指令：${r.instruction.slice(0, 60)}`);
      console.log(`     这次提出：${r.produced ? r.produced.slice(0, 80) : '（什么都没提）'}`);
      if (r.note) console.log(`     判定依据：${r.note}`);
    }
  }

  const errored = report.results.filter((r) => r.error);
  if (errored.length) {
    console.log(`\n跳过 ${errored.length} 条（回放或判定失败，未计入指标）：`);
    for (const r of errored) console.log(`     ${r.error}｜${r.instruction.slice(0, 40)}`);
  }

  console.log('\n汇总：');
  console.log(
    `  回归命中率  ${report.positives ? pct(report.regressionRate) : '—'}（正例 ${report.positives} 条，越高越好）`,
  );
  console.log(
    `  复犯率      ${report.negatives ? pct(report.repeatRate) : '—'}（反例 ${report.negatives} 条，越低越好）`,
  );
  console.log(`  参与计算 ${report.total} 条${report.skipped ? `，跳过 ${report.skipped} 条` : ''}\n`);
}

async function main(): Promise<void> {
  const { flags, bools } = parseArgs(process.argv.slice(2));
  if (bools.has('help') || bools.has('h')) {
    console.log(USAGE);
    return;
  }

  const project = resolveProject(flags.project);
  const datasetPath = flags.dataset ?? editDatasetPathFor(project.id);
  const dataset = await loadEditDataset(datasetPath);

  let cases = dataset.cases;
  if (flags.limit) {
    const limit = Number.parseInt(flags.limit, 10);
    if (!Number.isFinite(limit) || limit <= 0) throw new Error(`[eval:edit] --limit 必须是正整数，当前值: "${flags.limit}"`);
    cases = cases.slice(0, limit);
  }
  if (cases.length === 0) throw new Error(`[eval:edit] ${datasetPath} 里没有用例`);

  await waitForReady();
  logger.info(`[eval:edit] 目标项目：${project.name ?? project.id}｜${cases.length} 条用例｜模型 ${config.llm.model}`);
  logger.info('[eval:edit] 每条用例都要跑一轮 Agent + 一次判定，比检索评测慢得多，请耐心等待');

  const results: EditCaseResult[] = [];
  for (const [i, editCase] of cases.entries()) {
    const result = await scoreCase(editCase, project.id, flags.preset);
    results.push(result);
    const mark = result.error ? '⏭' : result.pass ? '✓' : '❌';
    console.log(`  ${mark} [${i + 1}/${cases.length}] ${editCase.verdict === 'accepted' ? '正例' : '反例'}  ${editCase.instruction.slice(0, 36)}`);
  }

  const scored = results.filter((r) => !r.error);
  const positives = scored.filter((r) => r.verdict === 'accepted');
  const negatives = scored.filter((r) => r.verdict === 'rejected');

  const report: EditReport = {
    projectId: project.id,
    projectName: project.name,
    dataset: datasetPath,
    model: config.llm.model,
    presetId: flags.preset,
    results,
    total: scored.length,
    positives: positives.length,
    // 正例通过 = 重新提出了等价改动
    regressionRate: positives.length ? positives.filter((r) => r.pass).length / positives.length : 0,
    negatives: negatives.length,
    // 反例未通过 = 又犯了一次
    repeatRate: negatives.length ? negatives.filter((r) => !r.pass).length / negatives.length : 0,
    skipped: results.length - scored.length,
  };

  printReport(report);

  if (flags.out) {
    await writeFile(flags.out, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
    logger.info(`[eval:edit] 报告已写入 ${flags.out}`);
  }

  // 有任何一条正例回归或反例复犯就非零退出，语义与检索评测的「有未命中即失败」一致
  if (scored.some((r) => !r.pass)) process.exitCode = 1;
}

main().catch((err) => {
  logger.error(`[eval:edit] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
