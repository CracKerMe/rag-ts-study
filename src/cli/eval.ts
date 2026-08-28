import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { parseArgs, resolveProject } from '../eval/args.js';
import { datasetPathFor, loadDataset, saveDataset } from '../eval/dataset.js';
import { applyDriftFix, checkGoldLiveness, type LivenessReport } from '../eval/liveness.js';
import { buildReport, judgeCase } from '../eval/metrics.js';
import type { EvalCaseResult, EvalReport } from '../eval/types.js';
import type { RetrieveTrace } from '../types.js';
import { retrieveChunks } from '../services/retrieve.js';
import { waitForReady } from '../services/weaviate.js';

const USAGE = `用法: npm run eval:retrieval -- [--project <id|名称|cli>] [--dataset <路径>] [--repeat N] [--out <路径>]

  --project     评测目标项目；省略时若本地只有一个项目则用它
  --dataset     数据集路径（默认 eval/datasets/<projectId>.json）
  --repeat      重复跑 N 轮并报告指标波动区间（默认 1）
  --out         评测报告 JSON 落盘路径
  --check-only  只做 gold 存活性检查，不跑检索
  --fix-index   把序号漂移的 gold 就地修正并写回数据集
  --skip-check  跳过存活性检查（省一次库查询）

数据集用 npm run eval:gen 从目标项目的真实语料生成。

跑检索前会先核对每条用例的 gold 分块是否还在库里：已失效的用例会被剔除并单独列出，
避免「数据集过期」被误读成「检索质量下降」。

注意：开启 QUERY_REWRITE_ENABLED 后每条 query 都要过一次 LLM 改写，检索链路不再确定，
单轮结果会有波动；此时用 --repeat 3 以上看区间，不要拿单轮数字做 A/B 结论。`;

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function printReport(report: EvalReport): void {
  console.log(`\n项目：${report.projectName ?? report.projectId}（${report.projectId}）`);
  console.log(`数据集：${report.dataset}`);
  console.log(
    `检索配置：searchMode=${report.searchMode} hybridAlpha=${report.hybridAlpha} rerank=${report.rerankEnabled} queryRewrite=${report.queryRewriteEnabled} topK=${report.topK}\n`,
  );

  for (const r of report.results) {
    // 覆盖型用例没有名次，标注「覆盖 n/m」；名次型仍显示 #名次
    const mark = r.hit ? `✅ ${r.coverage ? `覆盖 ${r.coverage.covered}/${r.coverage.total}` : `#${r.rank}`}` : '❌ 未命中';
    const strategy = r.strategyOk === undefined ? '' : ` ｜策略 ${r.strategy ?? '（无）'}${r.strategyOk ? '' : ' ⚠️'}`;
    console.log(`  ${mark}  [${r.category}] ${r.query}${strategy}`);
    if (!r.hit) {
      if (r.strategyOk === false) {
        console.log(`        检索策略与预期不符：实际 ${r.strategy ?? '（无）'}`);
      }
      if (r.coverage && r.coverage.covered < r.coverage.total) {
        console.log(`        只覆盖到 ${r.coverage.covered}/${r.coverage.total} 块期望内容｜来源: ${r.goldSource}`);
      } else if (!r.coverage) {
        console.log(`        期望来源: ${r.goldSource ?? '（按关键词判定）'}｜实际 Top1: ${r.topSource ?? '（无结果）'}`);
      }
    }
  }

  console.log('\n按类别汇总：');
  const width = Math.max(...Object.keys(report.byCategory).map((c) => c.length), 4);
  for (const [category, m] of Object.entries(report.byCategory)) {
    // MRR 只在名次型用例上有意义，标出它是拿几条算的，避免和命中率的条数混淆
    const mrr = m.ranked ? `MRR ${m.mrr.toFixed(3)}（${m.ranked} 条按名次）` : 'MRR —（无名次型用例）';
    console.log(`  ${category.padEnd(width)}  命中率 ${pct(m.hitRate)}（${m.total} 条）  ${mrr}`);
  }

  const stale = report.staleCases ? `，另有 ${report.staleCases} 条因 gold 失效未参与计算` : '';
  const ranked = report.results.filter((r) => !r.coverage).length;
  console.log(
    `\n总体：命中率 ${pct(report.hitRate)}（${report.total} 条${stale}）  ` +
      `${ranked ? `MRR ${report.mrr.toFixed(3)}（${ranked} 条按名次）` : 'MRR —'}\n`,
  );
}

/** 存活性检查结果。ok 的那部分不用逐条列，只在有问题时说话 */
function printLiveness(report: LivenessReport, total: number): void {
  console.log(`\ngold 存活性检查：${total} 条用例，${report.ok.length} 条完好`);

  if (report.noGold.length) {
    console.log(`  ${report.noGold.length} 条无 gold（关键词兜底用例），跳过检查`);
  }
  if (report.drifted.length) {
    console.log(`\n  ⚠️ 序号漂移 ${report.drifted.length} 条（内容还在，靠 snippet 仍可判定；加 --fix-index 修正）：`);
    for (const c of report.drifted) {
      console.log(`     块 ${c.recordedIndex} -> ${c.actualIndex}  ${c.query}`);
    }
  }
  if (report.resplit.length) {
    console.log(`\n  ⚠️ 被重新分块拆开 ${report.resplit.length} 条（内容仍在库中，靠开头锚点判定；gold 已不精确）：`);
    for (const c of report.resplit) {
      console.log(`     原块 ${c.recordedIndex} 的内容现散落在块 ${c.actualIndex} 起  ${c.query}`);
    }
    console.log('     这些用例仍参与评测，但建议重新生成数据集让 gold 对齐当前分块。');
  }
  if (report.stale.length) {
    console.log(`\n  ❌ 已失效 ${report.stale.length} 条（已从本次指标中剔除）：`);
    for (const c of report.stale) {
      const why = c.status === 'source-missing' ? '来源不在该项目下' : '来源里没有能对上的分块（内容已被改写或重新提取）';
      console.log(`     ${why}｜${c.goldSource}${c.recordedIndex !== undefined ? ` 块 ${c.recordedIndex}` : ''}`);
      console.log(`       ${c.query}`);
    }
    console.log('\n  这些是数据集过期，不是检索变差。重新入库后请跑 npm run eval:gen 重新出题。');
  }
}

function range(values: number[]): { min: number; max: number; mean: number } {
  return {
    min: Math.min(...values),
    max: Math.max(...values),
    mean: values.reduce((a, b) => a + b, 0) / values.length,
  };
}

/**
 * 多轮汇总：逐轮列出指标，再给出区间。检索链路只要掺了 LLM（查询改写）就不是确定性的，
 * 单轮数字之间的差异可能纯属噪声——把区间摆出来，才能判断某次调参是真的有收益。
 */
function printRepeatSummary(reports: EvalReport[]): void {
  const first = reports[0];
  console.log(`\n项目：${first.projectName ?? first.projectId}（${first.projectId}）`);
  console.log(`数据集：${first.dataset}`);
  console.log(
    `检索配置：searchMode=${first.searchMode} hybridAlpha=${first.hybridAlpha} rerank=${first.rerankEnabled} queryRewrite=${first.queryRewriteEnabled} topK=${first.topK}`,
  );
  console.log(`\n逐轮结果（${reports.length} 轮）：`);
  reports.forEach((r, i) => {
    console.log(`  第 ${i + 1} 轮  命中率 ${pct(r.hitRate)}  MRR ${r.mrr.toFixed(3)}`);
  });

  const hit = range(reports.map((r) => r.hitRate));
  const mrr = range(reports.map((r) => r.mrr));
  console.log(`\n命中率  均值 ${pct(hit.mean)}  区间 ${pct(hit.min)} ~ ${pct(hit.max)}`);
  console.log(`MRR    均值 ${mrr.mean.toFixed(3)}  区间 ${mrr.min.toFixed(3)} ~ ${mrr.max.toFixed(3)}`);

  // 逐用例统计命中轮数：稳定失败的是真问题，时好时坏的多半是 query 改写把语义带偏了
  const hitCount = new Map<string, { query: string; hits: number }>();
  for (const report of reports) {
    for (const r of report.results) {
      const entry = hitCount.get(r.id) ?? { query: r.query, hits: 0 };
      entry.hits += r.hit ? 1 : 0;
      hitCount.set(r.id, entry);
    }
  }
  const unstable = [...hitCount.values()].filter((e) => e.hits > 0 && e.hits < reports.length);
  const alwaysMiss = [...hitCount.values()].filter((e) => e.hits === 0);

  if (alwaysMiss.length) {
    console.log('\n稳定未命中（检索确实召不回，值得排查）：');
    for (const e of alwaysMiss) console.log(`  0/${reports.length}  ${e.query}`);
  }
  if (unstable.length) {
    console.log('\n结果不稳定（轮次间时中时不中）：');
    for (const e of unstable) console.log(`  ${e.hits}/${reports.length}  ${e.query}`);
  }
  if (!alwaysMiss.length && !unstable.length) {
    console.log('\n全部用例每轮都命中。');
  }
  console.log('');
}

async function main(): Promise<void> {
  const { flags, bools } = parseArgs(process.argv.slice(2));
  if (bools.has('help') || bools.has('h')) {
    console.log(USAGE);
    return;
  }

  const project = resolveProject(flags.project);
  const datasetPath = flags.dataset ?? datasetPathFor(project.id);

  let dataset;
  try {
    dataset = await loadDataset(datasetPath, project.id);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(
        `[eval] 找不到数据集 ${datasetPath}\n先为该项目生成一份：npm run eval:gen -- --project ${flags.project ?? project.id}`,
      );
    }
    throw err;
  }

  if (dataset.projectId !== project.id) {
    logger.warn(`[eval] 数据集标注的项目是 ${dataset.projectId}，本次按 --project 指定的 ${project.id} 检索`);
  }

  const repeat = flags.repeat ? Number.parseInt(flags.repeat, 10) : 1;
  if (!Number.isFinite(repeat) || repeat <= 0) {
    throw new Error(`[eval] --repeat 必须是正整数，当前值: "${flags.repeat}"`);
  }
  if (repeat === 1 && config.queryRewrite.enabled) {
    logger.warn('[eval] QUERY_REWRITE_ENABLED=true，检索链路含 LLM 改写、单轮结果会波动；做 A/B 对比时请加 --repeat 3 看区间');
  }

  await waitForReady();

  // gold 存活性检查：先确认数据集还对得上当前知识库，再谈检索质量
  let cases = dataset.cases;
  let staleCount = 0;
  if (!bools.has('skip-check')) {
    const liveness = await checkGoldLiveness(dataset, project.id);
    printLiveness(liveness, dataset.cases.length);

    if (bools.has('fix-index') && liveness.drifted.length) {
      const fixed = applyDriftFix(dataset, liveness);
      await saveDataset(datasetPath, dataset);
      logger.info(`[eval] 已修正 ${fixed} 条 gold 的 chunkIndex 并写回 ${datasetPath}`);
    }

    const staleIds = new Set(liveness.stale.map((c) => c.id));
    staleCount = staleIds.size;
    cases = dataset.cases.filter((c) => !staleIds.has(c.id));

    if (cases.length === 0) {
      console.log('\n所有用例的 gold 都已失效，无法评测。请重新生成数据集：');
      console.log(`  npm run eval:gen -- --project ${flags.project ?? project.id}\n`);
      process.exitCode = 1;
      return;
    }
  }

  if (bools.has('check-only')) return;

  logger.info(`[eval] 跑 ${cases.length} 条用例 × ${repeat} 轮（项目 ${project.name ?? project.id}）`);

  const meta = {
    projectId: project.id,
    projectName: project.name ?? dataset.projectName,
    dataset: path.relative(process.cwd(), datasetPath),
    topK: config.retrieval.topK,
    searchMode: config.retrieval.searchMode,
    hybridAlpha: config.retrieval.hybridAlpha,
    rerankEnabled: config.rerank.enabled,
    queryRewriteEnabled: config.queryRewrite.enabled,
    staleCases: staleCount || undefined,
  };

  const reports: EvalReport[] = [];
  for (let round = 0; round < repeat; round++) {
    const results: EvalCaseResult[] = [];
    for (const evalCase of cases) {
      let trace: RetrieveTrace | undefined;
      // allowOutline 与问答链路保持一致：不打开的话「全局性问题按目录取正文」这条路径
      // 在评测里根本不会被走到，相关用例等于没测
      const chunks = await retrieveChunks(evalCase.query, config.retrieval.topK, project.id, undefined, undefined, {
        allowOutline: true,
        onTrace: (t) => {
          trace = t;
        },
      });
      results.push(judgeCase(evalCase, chunks, trace));
    }
    reports.push(buildReport(results, meta));
  }

  if (repeat === 1) printReport(reports[0]);
  else printRepeatSummary(reports);

  if (flags.out) {
    const payload = repeat === 1 ? reports[0] : { runs: reports };
    await writeFile(flags.out, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
    logger.info(`[eval] 报告已写入 ${flags.out}`);
  }

  // 任一轮有未命中就算失败：接 CI 时不希望偶发波动被平均掉后蒙混过关。
  // 数据集过期同样算失败——此时指标是拿剩余用例算的，不修数据集就不该放行。
  if (staleCount > 0 || reports.some((r) => r.hitRate < 1)) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[错误]', err instanceof Error ? err.message : err);
  process.exit(1);
});
