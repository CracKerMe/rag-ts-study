import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { answerQuestion, displayName } from '../rag.js';
import { waitForReady } from '../services/weaviate.js';

/** CLI 问答不感知 project 概念，统一归到这个固定项目下（与 src/ingest.ts 的 CLI_PROJECT_ID 保持一致） */
const CLI_PROJECT_ID = 'cli';

async function run(question: string): Promise<void> {
  process.stdout.write('\n助手: ');
  const { sources } = await answerQuestion(question, CLI_PROJECT_ID, (token) => process.stdout.write(token));
  process.stdout.write('\n\n');
  logger.info(`参考来源（Top ${config.retrieval.topK}）:`);
  sources.forEach((s, i) => {
    const metric =
      s.score !== undefined ? `得分 ${s.score.toFixed(4)}` : `距离 ${(s.distance ?? Infinity).toFixed(4)}`;
    console.log(`  [${i + 1}] ${displayName(s)}（块 ${s.chunkIndex}，${metric}）`);
  });
  console.log('');
}

async function main(): Promise<void> {
  await waitForReady();

  const oneShot = process.argv[2];
  if (oneShot) {
    await run(oneShot);
    return;
  }

  const rl = createInterface({ input, output });
  logger.info('进入交互问答模式（输入 exit / quit 退出）');
  while (true) {
    const question = (await rl.question('\n你: ')).trim();
    if (!question) continue;
    if (/^(exit|quit|q)$/i.test(question)) break;
    await run(question);
  }
  rl.close();
}

main().catch((err) => {
  console.error('[错误]', err instanceof Error ? err.message : err);
  process.exit(1);
});
