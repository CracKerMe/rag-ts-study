import { config } from '../config.js';
import { logger } from '../logger.js';
import { ingestPath } from '../ingest.js';
import { waitForReady } from '../services/weaviate.js';

async function main(): Promise<void> {
  const target = process.argv[2];
  if (!target) {
    console.error('用法: npm run ingest -- <文件或目录路径>');
    console.error('示例: npm run ingest -- ./examples/sample.md');
    process.exit(1);
  }

  logger.info('等待 Weaviate 就绪...');
  await waitForReady();

  const results = await ingestPath(target);
  const total = results.reduce((sum, r) => sum + r.chunks, 0);
  logger.info(
    `入库完成：${results.length} 个文件、${total} 个分块已写入向量库（class: ${config.weaviate.className}）`,
  );
}

main().catch((err) => {
  console.error('[错误]', err instanceof Error ? err.message : err);
  process.exit(1);
});
