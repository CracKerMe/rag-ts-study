import { createHash } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { config } from './config.js';
import { logger } from './logger.js';
import { embedder } from './services/embedder.js';
import { ensureSchema, listDocs, replaceDocumentRecords } from './services/weaviate.js';
import { chunkMarkdown } from './chunker.js';
import { isSupported, parseDocument } from './services/document.js';
import { commitDocumentVersion, findDocumentByFilename, getDocument, initDb, renameDocument } from './services/db.js';

export interface IngestResult {
  /** 入库文档的标识：解析后文本的 sha256（向量库里认的就是它） */
  docId: string;
  /** 原始文件名，只记在 SQLite 里供展示 */
  filename: string;
  chunks: number;
  /** 内容与库里已有文档完全一致，本次未重复入库（chunks 为该内容在库里现有的分块数） */
  skipped?: boolean;
  /** 命中的已有文档的文件名（skipped 时给出，可能与本次文件名不同） */
  duplicateOf?: string;
}

export interface IngestOptions {
  /** 跳过内容查重，强制重新解析入库（用于修了分块/元数据逻辑后重建索引） */
  force?: boolean;
}

/**
 * CLI 入库默认落到公共库桶（config.retrieval.commonProjectId）：这批文档不属于某个具体
 * Project，而是所有项目都能检索到的公共资料。需要按用途区分时，用 --project 显式指定桶。
 */
function defaultProjectId(): string {
  return config.retrieval.commonProjectId;
}

function buildDocumentSummary(text: string): { title: string; summary: string } {
  const cleaned = text.replace(/\r/g, '').trim();
  const lines = cleaned
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const title =
    lines.find((line) => /^#{1,6}\s+/.test(line))?.replace(/^#{1,6}\s+/, '').trim() ||
    lines.find((line) => line.length <= 120 && /[\p{L}\p{N}]/u.test(line))?.trim() ||
    '文档摘要';

  const snippets = lines
    .filter((line) => line.length > 6 && !/^#{1,6}\s+/.test(line))
    .slice(0, 8)
    .join(' · ')
    .slice(0, 1200);

  return {
    title: title.slice(0, 200),
    summary: snippets || `${title}：文档内容已成功索引。`,
  };
}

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

/**
 * 内容查重：docId 就是解析后文本的 sha256，同一份内容无论叫什么文件名、从哪条路径来，
 * 算出的 docId 都一样。命中后还会核对 Weaviate 里那份文档的分块确实还在——向量被单独
 * 删掉时不能跳过，否则这份资料就再也补不回来了。
 */
async function findAlive(docId: string, projectId: string): Promise<{ filename: string; chunks: number } | undefined> {
  initDb();
  const row = getDocument(projectId, docId);
  if (!row) return undefined;
  const alive = (await listDocs(projectId)).find((doc) => doc.docId === docId && doc.chunks > 0);
  return alive ? { filename: row.filename, chunks: alive.chunks } : undefined;
}

/**
 * 将已解析出的纯文本分块、向量化并写入 Weaviate（不含文件读取）。
 * @param filename 原始文件名，只作为业务属性存进 SQLite，不进向量库
 */
export async function ingestText(
  text: string,
  filename: string,
  projectId: string,
  opts: IngestOptions = {},
): Promise<IngestResult> {
  if (!text.trim()) throw new Error(`[ingest] 文档「${filename}」没有可提取文本；扫描版 PDF / 图片文件请确认 OCR 依赖已安装并重试`);
  const docId = createHash('sha256').update(text).digest('hex');
  const existing = opts.force ? undefined : await findAlive(docId, projectId);
  if (existing) {
    logger.info(
      existing.filename === filename
        ? `[ingest] 内容未变化，跳过重复入库: ${filename}`
        : `[ingest] 内容与已入库的「${existing.filename}」完全一致，跳过重复入库: ${filename}`,
    );
    // 同一份内容换个文件名重新上传：索引一个字都不用动，只把展示用的文件名更新掉
    if (existing.filename !== filename) renameDocument(docId, projectId, filename);
    // chunks 返回该内容在库里现有的分块数（不是本次新写入的），调用方用 skipped 区分
    return { docId, filename, chunks: existing.chunks, skipped: true, duplicateOf: existing.filename };
  }

  const chunks = chunkMarkdown(
    text,
    { chunkSize: config.retrieval.chunkSize, overlap: config.retrieval.chunkOverlap },
    docId,
  );
  if (chunks.length === 0) throw new Error(`[ingest] 文档「${filename}」分块结果为空，未写入知识库`);

  const summary = buildDocumentSummary(text);
  const summaryText = `${summary.title}\n\n${summary.summary}`;
  const [summaryVector, ...chunkVectors] = await embedInBatches([summaryText, ...chunks.map((c) => c.text)]);
  const records = [
    {
      text: summaryText,
      docId,
      projectId,
      chunkIndex: -1,
      metadata: JSON.stringify({ type: 'document_summary', title: summary.title, source: filename }),
      vector: summaryVector,
    },
    ...chunks.map((c, i) => ({
      text: c.text,
      docId: c.docId,
      projectId,
      chunkIndex: c.index,
      metadata: c.metadata,
      vector: chunkVectors[i],
    })),
  ];

  initDb();
  // 「同名文件换了内容」= 同一份业务文档的新版本。docId 是内容寻址的，新内容必然是新的
  // docId，所以旧版本的分块不会被自动覆盖，必须显式清掉，否则新旧两版会同时被召回。
  const previous = findDocumentByFilename(projectId, filename);
  const version = previous ? (previous.docId !== docId ? previous.version + 1 : previous.version) : 1;
  if (previous && previous.docId !== docId) {
    logger.info(`[ingest] 「${filename}」内容已变化，清理旧版本 (docId ${previous.docId.slice(0, 12)}…)`);
  }

  await replaceDocumentRecords(records, previous?.docId);
  logger.info(`[ingest] 写入 Weaviate 完成: ${records.length} 条 (${basename(filename)} -> docId ${docId.slice(0, 12)}…)`);

  commitDocumentVersion(docId, projectId, filename, version, previous?.docId);
  return { docId, filename, chunks: records.length };
}

/** 处理单个文件：解析 -> 分块 -> 向量化 -> 写入 Weaviate */
export async function ingestFile(filePath: string, projectId = defaultProjectId(), opts: IngestOptions = {}): Promise<IngestResult> {
  const { text } = await parseDocument(filePath);
  return ingestText(text, filePath, projectId, opts);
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

/** 处理文件或目录（递归），入库前确保 schema 就绪；projectId 缺省为公共库桶 */
export async function ingestPath(target: string, projectId = defaultProjectId(), opts: IngestOptions = {}): Promise<IngestResult[]> {
  await ensureSchema();
  const info = await stat(target);

  if (!info.isDirectory()) {
    return [await ingestFile(target, projectId, opts)];
  }

  const files = await listFiles(target);
  const results: IngestResult[] = [];
  for (const file of files) {
    if (isSupported(file)) {
      results.push(await ingestFile(file, projectId, opts));
    }
  }
  return results;
}
