import { config } from '../config.js';
import { logger } from '../logger.js';
import { ingestPath } from '../ingest.js';
import { waitForReady } from '../services/weaviate.js';

interface CliArgs {
  target?: string;
  projectId: string;
  force: boolean;
}

/**
 * 解析参数：`pnpm run ingest <路径> [--project <id>] [--force]`。
 * 缺省落在公共库桶（config.retrieval.commonProjectId），有区分需求时用 --project 指定；
 * 同内容的文件默认跳过（查重），--force 可强制重建。
 */
function parseArgs(argv: string[]): CliArgs {
  // 部分包管理器会把参数分隔符 `--` 一起透传进来，这里统一忽略
  const args = argv.filter((arg) => arg !== '--');
  let target: string | undefined;
  let projectId = config.retrieval.commonProjectId;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--project' || arg === '-p') {
      const value = args[++i];
      if (!value) throw new Error('--project 需要一个项目标识，例如 --project bmw-report');
      projectId = value;
    } else if (arg.startsWith('--project=')) {
      projectId = arg.slice('--project='.length);
    } else if (arg === '--force' || arg === '-f') {
      force = true;
    } else if (!target) {
      target = arg;
    }
  }

  if (projectId.trim() === '') throw new Error('--project 的项目标识不能为空');
  return { target, projectId: projectId.trim(), force };
}

async function main(): Promise<void> {
  const { target, projectId, force } = parseArgs(process.argv.slice(2));
  if (!target) {
    console.error('用法: pnpm run ingest <文件或目录路径> [--project <项目标识>] [--force]');
    console.error('示例: pnpm run ingest ./examples/sample.md');
    console.error(`      pnpm run ingest ./docs --project bmw-report   # 不指定则落在公共库「${config.retrieval.commonProjectId}」`);
    console.error('      pnpm run ingest ./docs --force                # 内容相同的文件默认跳过，--force 强制重建');
    process.exit(1);
  }

  logger.info('等待 Weaviate 就绪...');
  await waitForReady();

  const results = await ingestPath(target, projectId, { force });
  const total = results.filter((r) => !r.skipped).reduce((sum, r) => sum + r.chunks, 0);
  const skipped = results.filter((r) => r.skipped);
  const scope = projectId === config.retrieval.commonProjectId ? `公共库 ${projectId}` : `项目 ${projectId}`;
  logger.info(
    `入库完成：${results.length - skipped.length} 个文件、${total} 个分块已写入 ${scope}（class: ${config.weaviate.className}）`,
  );
  if (skipped.length > 0) {
    logger.info(`跳过 ${skipped.length} 个重复文件（内容已在库中，加 --force 可强制重建）：`);
    for (const r of skipped) {
      logger.info(`  - ${r.filename}${r.duplicateOf && r.duplicateOf !== r.filename ? ` → 已有「${r.duplicateOf}」` : ''}`);
    }
  }
}

main().catch((err) => {
  console.error('[错误]', err instanceof Error ? err.message : err);
  process.exit(1);
});
