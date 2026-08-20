import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { config } from './config.js';
import { logger } from './logger.js';
import { embedder } from './services/embedder.js';
import { batchInsert, ensureSchema } from './services/weaviate.js';
import { chunkMarkdown } from './chunker.js';
import { isSupported, parseDocument } from './services/document.js';
import { initDb, touchDocument } from './services/db.js';

export interface IngestResult {
  source: string;
  chunks: number;
}

/** CLI 批量入库不感知 project 概念，统一归到这个固定项目下 */
const CLI_PROJECT_ID = 'cli';

async function embedInBatches(texts: string[]): Promise<number[][]> {
  const size = config.retrieval.embedBatchSize;
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += size) {
    const batch = texts.slice(i, i + size);
    logger.info(`[ingest] Embedding ${i + 1}–${Math.min(i + size, texts.length)} / ${texts.length}`);
    out.push(...(await embedder.embed(batch)));
  }
  return out;
}

/** 将已解析出的纯文本分块、向量化并写入 Weaviate（不含文件读取） */
export async function ingestText(text: string, source: string, projectId: string): Promise<IngestResult> {
  const chunks = chunkMarkdown(
    text,
    { chunkSize: config.retrieval.chunkSize, overlap: config.retrieval.chunkOverlap },
    source,
  );
  if (chunks.length === 0) {
    logger.warn(`[ingest] 内容为空，跳过入库: ${source}`);
    return { source, chunks: 0 };
  }

  const vectors = await embedInBatches(chunks.map((c) => c.text));
  const records = chunks.map((c, i) => ({
    text: c.text,
    source: c.source,
    projectId,
    chunkIndex: c.index,
    metadata: c.metadata,
    vector: vectors[i],
  }));

  await batchInsert(records);
  logger.info(`[ingest] 写入 Weaviate 完成: ${records.length} 条 (${basename(source)})`);
  initDb();
  touchDocument(source, projectId);
  return { source, chunks: records.length };
}

/** 处理单个文件：解析 -> 分块 -> 向量化 -> 写入 Weaviate */
export async function ingestFile(filePath: string): Promise<IngestResult> {
  const { text } = await parseDocument(filePath);
  if (!text.trim()) {
    logger.warn(`[ingest] 文件内容为空，跳过: ${filePath}`);
    return { source: filePath, chunks: 0 };
  }
  return ingestText(text, filePath, CLI_PROJECT_ID);
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** 处理文件或目录（递归），入库前确保 schema 就绪 */
export async function ingestPath(target: string): Promise<IngestResult[]> {
  await ensureSchema();
  const info = await stat(target);

  if (!info.isDirectory()) {
    return [await ingestFile(target)];
  }

  const files = await listFiles(target);
  const results: IngestResult[] = [];
  for (const file of files) {
    if (isSupported(file)) {
      results.push(await ingestFile(file));
    }
  }
  return results;
}
