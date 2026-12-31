import { logger } from '../logger.js';
import { parseArgs, resolveProject } from '../eval/args.js';
import { datasetPathFor, saveDataset } from '../eval/dataset.js';
import { generateDataset } from '../eval/generate.js';
import { waitForReady } from '../services/weaviate.js';

const USAGE = `用法: npm run eval:gen -- [--project <id|名称|cli>] [--source <文件名>]... [--per-source N] [--out <路径>]

  --project      评测目标项目；省略时若本地只有一个项目则用它
  --source       只针对指定来源出题，可重复传；省略表示项目下全部文档
  --per-source   每个来源出多少题（默认 5）
  --out          数据集写入路径（默认 eval/datasets/<projectId>.json）

从目标项目已入库的真实分块反向出题，出题所依据的分块即为标准答案。`;

async function main(): Promise<void> {
  const { flags, bools, positional } = parseArgs(process.argv.slice(2));
  if (bools.has('help') || bools.has('h')) {
    console.log(USAGE);
    return;
  }

  const project = resolveProject(flags.project);
  // --source 可重复传：parseArgs 只留最后一个，这里额外把裸参数也当来源用
  const sources = [flags.source, ...positional].filter((s): s is string => Boolean(s));
  const perSource = flags['per-source'] ? Number.parseInt(flags['per-source'], 10) : 5;
  if (!Number.isFinite(perSource) || perSource <= 0) {
    throw new Error(`[eval] --per-source 必须是正整数，当前值: "${flags['per-source']}"`);
  }

  await waitForReady();
  logger.info(`[eval] 目标项目：${project.name ?? project.id}（${project.id}）`);

  const dataset = await generateDataset({
    projectId: project.id,
    projectName: project.name,
    sources: sources.length ? sources : undefined,
    perSource,
  });

  const outPath = flags.out ?? datasetPathFor(project.id);
  await saveDataset(outPath, dataset);
  logger.info(`[eval] 已生成 ${dataset.cases.length} 条用例 -> ${outPath}`);
  console.log('\n生成的问题预览：');
  for (const c of dataset.cases) {
    console.log(`  [${c.category ?? '未分类'}] ${c.query}`);
    console.log(`      gold: ${c.gold?.filename || c.gold?.docId} 块 ${c.gold?.chunkIndex}`);
  }
  console.log('\n建议人工过一遍：删掉问得不清楚的，改掉答案不唯一的。数据集含语料原文摘录，默认不提交（已 .gitignore）；仅在确认语料允许再分发时再自行纳入版本管理。\n');
}

main().catch((err) => {
  console.error('[错误]', err instanceof Error ? err.message : err);
  process.exit(1);
});
