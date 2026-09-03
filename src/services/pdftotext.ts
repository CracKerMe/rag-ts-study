import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { config } from '../config.js';
import { logger } from '../logger.js';
import type { PdfParseResult } from '../types.js';

/** 换页符。pdftotext 用它分页，chunker 靠它给每个分块标页码，全链路必须原样保留 */
const FORM_FEED = '\f';

function run(bin: string, args: string[], timeoutMs: number, notFoundHint?: string): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        rejectPromise(
          new Error(
            `[pdf] 找不到可执行文件 "${bin}"，${notFoundHint ?? '请先安装对应工具或配置其可执行文件路径'}`,
          ),
        );
      } else {
        rejectPromise(err);
      }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        rejectPromise(new Error(`[pdf] 命令执行超时（${timeoutMs}ms）: ${bin}`));
      } else if (code === 0) {
        resolvePromise(stdout);
      } else {
        rejectPromise(new Error(`[pdf] 命令执行失败 (exit ${code}): ${bin}: ${stderr.slice(0, 500)}`));
      }
    });
  });
}

async function pageCount(filePath: string): Promise<number> {
  const output = await run(
    config.ocr.pdfinfoBin,
    [resolve(filePath)],
    config.ocr.timeoutMs,
    'OCR 依赖 Poppler，请执行 brew install poppler，或通过 OCR_PDFINFO_BIN 指定路径',
  );
  const match = output.match(/^Pages:\s*(\d+)\s*$/m);
  if (!match) throw new Error('[ocr] 无法从 PDF 获取页数');
  const pages = Number(match[1]);
  if (pages < 1) throw new Error('[ocr] PDF 不包含可处理的页面');
  return pages;
}

function effectiveOcrDpi(pageCount: number): number {
  const base = config.ocr.dpi;
  if (pageCount <= 20) return base;
  if (pageCount <= 60) return Math.min(base, 200);
  if (pageCount <= 120) return Math.min(base, 180);
  return Math.min(base, 150);
}

/** 页眉页脚里的纯页码行（`3` / `第 3 页` / `Page 3 of 10`），逐页去掉 */
function isPageNumberLine(line: string): boolean {
  const text = line.trim();
  if (!text) return false;
  if (/^(?:page|页|第)\s*\d+\s*(?:页|\/\s*\d+|of\s+\d+)?$/i.test(text)) return true;
  return /^\d{1,3}\s*(?:\/\s*\d{1,3}|of\s+\d{1,3})?$/i.test(text);
}

/**
 * 文字层清洗：只做「安全」的规范化。
 *
 * 这里**刻意不做** trim / 去空行 / 压缩空白 / 全局去重——下游 outline.ts 靠缩进判断
 * 表格与代码块、靠空行判断无编号标题，chunker 靠换页符统计页码，这几样清掉了，
 * 分块出来的 heading 和 page 元数据就全是错的（见 README 设计说明「PDF 文字层的清洗边界」）。
 */
export function cleanTextLayer(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- 只保留 \t \n \f，其余控制字符是解码残留
    .replace(/[\u0000-\u0008\u000B\u000E-\u001F\u007F]/g, '')
    .split('\n')
    .map((line) => (isPageNumberLine(line) ? '' : line.replace(/[ \t]+$/, '')))
    .join('\n')
    .replace(/\n{4,}/g, '\n\n\n');
}

/**
 * OCR 结果清洗：**单页粒度**。行内空白压缩、去重都只在一页范围内做——
 * 跨页去重会把「每页都出现的表头」「重复的表格行」当噪声删掉，那是正文而不是噪声。
 */
function cleanOcrText(text: string): string {
  const lines = text
    .replace(/\r/g, '\n')
    .split(/\n+/)
    .map((line) => line.replace(/[\u0000\t ]+/g, ' ').trim())
    .filter((line) => line.length > 0);

  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const line of lines) {
    if (isPageNumberLine(line)) continue;
    if (/^[-_=]{3,}$/.test(line)) continue;
    if (line.length <= 1 && !/[A-Za-z0-9\u4E00-\u9FFF]/.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    cleaned.push(line);
  }

  return cleaned
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function computeOcrQualityScore(text: string): number {
  const cleaned = cleanOcrText(text);
  if (!cleaned) return 0;

  const lines = cleaned.split(/\n+/).filter(Boolean);
  const compact = cleaned.replace(/\s+/g, ' ').trim();
  const alnum = compact.match(/[A-Za-z0-9\u4E00-\u9FFF]/g)?.length ?? 0;
  const words = compact.match(/[A-Za-z0-9\u4E00-\u9FFF]+/g)?.length ?? 0;
  const blanks = lines.filter((line) => line.length < 3).length;
  const repeated = lines.filter((line, index) => index > 0 && line === lines[index - 1]).length;

  return Math.max(0, compact.length * 0.35 + alnum * 2 + words * 5 - blanks * 25 - repeated * 30);
}

/** 判断一页的文字层是否弱到需要走 OCR（整页是图、或只抽出零星字符） */
function shouldUseOcrForText(text: string): boolean {
  const cleaned = cleanOcrText(text);
  const compact = cleaned.replace(/\s+/g, ' ').trim();
  if (!compact) return true;

  const quality = computeOcrQualityScore(cleaned);
  const ratio = (cleaned.match(/[A-Za-z0-9\u4E00-\u9FFF]/g)?.length ?? 0) / Math.max(cleaned.length, 1);
  const words = cleaned.match(/[A-Za-z0-9\u4E00-\u9FFF]+/g)?.length ?? 0;
  return quality < config.ocr.minQualityScore || ratio < 0.35 || words < 8;
}

async function runTesseract(
  imagePath: string,
  psm: string | number,
  dpi: number,
  timeoutMs: number,
): Promise<string> {
  const psmValue = psm === 'auto' ? 6 : Number(psm);
  const safePsm = Number.isFinite(psmValue) ? psmValue : 6;
  const text = await run(
    config.ocr.tesseractBin,
    [
      resolve(imagePath),
      'stdout',
      '-l',
      config.ocr.lang,
      '--psm',
      String(safePsm),
      '--dpi',
      String(Math.max(72, Math.round(dpi))),
    ],
    timeoutMs,
    '请执行 brew install tesseract tesseract-lang；也可通过 TESSERACT_BIN 指定路径',
  );
  return cleanOcrText(text);
}

/** 同一张图片的两次 OCR 结果取并集（行级去重），用于不同 psm 各自认出一部分的情况 */
function mergeOcrResults(...texts: string[]): string {
  const unique = new Set<string>();
  const merged: string[] = [];

  for (const text of texts) {
    if (!text) continue;
    for (const line of cleanOcrText(text).split(/\n+/)) {
      const normalized = line.trim();
      if (!normalized || unique.has(normalized)) continue;
      unique.add(normalized);
      merged.push(normalized);
    }
  }

  return merged.join('\n').trim();
}

function detectPageOcrProfile(text: string): { psm: number; reason: 'body' | 'table' | 'mixed' } {
  const cleaned = cleanOcrText(text);
  const compact = cleaned.replace(/\s+/g, ' ').trim();
  const lines = cleaned.split(/\n+/).filter(Boolean);
  const shortLineRatio = lines.filter((line) => line.length <= 3).length / Math.max(lines.length, 1);
  // 表格特征按「多行都像表格行」判断：单行里出现一次分隔符不足以说明整页是表格
  const tableLines = lines.filter(
    (line) => /\|/.test(line) || /\S\s{3,}\S\s{3,}\S/.test(line) || /^\s*\S+(?:\s+[-\d.,%]+){2,}\s*$/.test(line),
  ).length;
  const tableLikely = lines.length >= 3 && tableLines / lines.length > 0.4;
  const mixedLikely =
    compact.length > 0 &&
    compact.length < 500 &&
    (/[\u4E00-\u9FFF].*[A-Za-z]/.test(compact) || shortLineRatio > 0.4);

  if (tableLikely) return { psm: Number(config.ocr.tablePsm), reason: 'table' };
  if (mixedLikely || computeOcrQualityScore(cleaned) < config.ocr.minQualityScore) {
    return { psm: Number(config.ocr.fallbackPsm), reason: 'mixed' };
  }
  return { psm: Number(config.ocr.psm), reason: 'body' };
}

/** 两次 OCR 结果分数接近时取并集，差距明显时取高分的那份 */
function chooseBetterOcrResult(primary: string, fallback: string): string {
  if (!primary) return fallback;
  if (!fallback) return primary;

  const primaryScore = computeOcrQualityScore(primary);
  const fallbackScore = computeOcrQualityScore(fallback);
  const delta = Math.abs(primaryScore - fallbackScore);
  const threshold = Math.max(primaryScore, fallbackScore) * 0.15;

  if (delta <= threshold) return mergeOcrResults(primary, fallback);
  return fallbackScore > primaryScore ? fallback : primary;
}

/**
 * 文字层与 OCR 二选一，**不取并集**：两者是同一页的两种排版形态，并集会把同一句话
 * 用两种缩进各留一份，分块后互相稀释。
 */
function pickBetterPageText(textLayer: string, ocrText: string): string {
  if (!textLayer.trim()) return ocrText;
  if (!ocrText.trim()) return textLayer;
  return computeOcrQualityScore(ocrText) > computeOcrQualityScore(textLayer) ? ocrText : textLayer;
}

/** 固定并发的任务池；任一任务抛错立即向上抛（外层会清理临时目录） */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

interface OcrPageContext {
  filePath: string;
  dir: string;
  dpi: number;
  deadline: number;
}

function remainingMs(deadline: number): number {
  const left = deadline - Date.now();
  if (left <= 0) throw new Error(`[ocr] OCR 超时（${config.ocr.timeoutMs}ms）`);
  return left;
}

async function renderPage(ctx: OcrPageContext, page: number, dpi: number): Promise<string> {
  const prefix = join(ctx.dir, `page-${page}-${dpi}`);
  await run(
    config.ocr.pdftoppmBin,
    ['-f', String(page), '-l', String(page), '-r', String(dpi), '-png', resolve(ctx.filePath), prefix],
    remainingMs(ctx.deadline),
    'OCR 依赖 Poppler，请执行 brew install poppler，或通过 OCR_PDFTOPPM_BIN 指定路径',
  );
  const image = (await readdir(ctx.dir)).find(
    (name) => name.startsWith(`page-${page}-${dpi}-`) && name.endsWith('.png'),
  );
  if (!image) throw new Error(`[ocr] 无法渲染 PDF 第 ${page} 页`);
  return join(ctx.dir, image);
}

/**
 * 单页 OCR，按需逐级加码，正常正文页只跑一次 tesseract：
 *   1. 基准 psm 跑一遍；结果合格且不像表格就收工
 *   2. 按版式特征换个 psm 重跑**同一张图**（不重渲染，只是换切分策略）
 *   3. 仍然不合格才提高分辨率重渲染再认一次——只有这一步真的在「更高 DPI」上做
 *
 * 旧实现第 2 步传的是放大后的 dpi，图片却没重渲染，等于拿错误的分辨率参数去认同一张图：
 * 白花一倍时间，还会误导 tesseract 的内部缩放。
 */
async function ocrPage(ctx: OcrPageContext, page: number): Promise<string> {
  const imagePath = await renderPage(ctx, page, ctx.dpi);
  const cleanup: string[] = [imagePath];
  try {
    let text = await runTesseract(imagePath, config.ocr.psm, ctx.dpi, remainingMs(ctx.deadline));
    const profile = detectPageOcrProfile(text);
    if (profile.reason !== 'body') {
      const fallback = await runTesseract(imagePath, profile.psm, ctx.dpi, remainingMs(ctx.deadline));
      text = chooseBetterOcrResult(text, fallback);
    }

    if (shouldUseOcrForText(text)) {
      const highDpi = Math.round(ctx.dpi * config.ocr.recheckDpiRatio);
      const highResPath = await renderPage(ctx, page, highDpi);
      cleanup.push(highResPath);
      const retryPsm = detectPageOcrProfile(text).psm || Number(config.ocr.fallbackPsm);
      const retry = await runTesseract(highResPath, retryPsm, highDpi, remainingMs(ctx.deadline));
      text = chooseBetterOcrResult(text, retry);
    }
    return text;
  } finally {
    await Promise.all(cleanup.map((path) => rm(path, { force: true })));
  }
}

/** 把 pdftotext 的输出按换页符切成恰好 pages 页（末尾换页符会多切一段空串） */
function splitPages(raw: string, pages: number): string[] {
  const parts = raw.split(FORM_FEED);
  while (parts.length > pages && parts[parts.length - 1].trim() === '') parts.pop();
  while (parts.length < pages) parts.push('');
  return parts.slice(0, pages);
}

export async function parseImage(filePath: string): Promise<PdfParseResult> {
  if (!config.ocr.enabled) {
    return { text: '', meta: { source: filePath, engine: 'tesseract-disabled' } };
  }

  const deadline = Date.now() + config.ocr.timeoutMs;
  let text = await runTesseract(filePath, config.ocr.psm, config.ocr.dpi, remainingMs(deadline));
  const profile = detectPageOcrProfile(text);
  if (profile.reason !== 'body' || shouldUseOcrForText(text)) {
    // 图片文件没法重渲染，只能换 psm 再认一遍同一张图；dpi 必须如实传，否则 tesseract 缩放判断会错
    const fallback = await runTesseract(filePath, profile.psm, config.ocr.dpi, remainingMs(deadline));
    text = chooseBetterOcrResult(text, fallback);
  }

  return { text, meta: { source: filePath, engine: 'tesseract-image' } };
}

/**
 * PDF 解析：一次 pdftotext 抽出全文文字层，**按页**判断哪些页需要 OCR 兜底，只补那几页。
 *
 * 这样做的三个理由：
 *  - 图文混排的 PDF（正文有文字层、插图页是扫描件）以前是整篇一起判断的，只要正文够多就
 *    整篇跳过 OCR，插图页的内容一个字都进不了库；
 *  - 反过来，只要有几页是图，以前就要把整篇几百页全 OCR 一遍；
 *  - 页与页的对应关系保住了，输出仍以换页符分页，chunker 能给每个分块标上页码。
 */
export async function parsePdf(filePath: string): Promise<PdfParseResult> {
  const pages = await pageCount(filePath);
  const { layout, timeoutMs } = config.pdftotext;
  const args = ['-enc', 'UTF-8'];
  if (layout) args.push('-layout');
  args.push(resolve(filePath), '-');

  const raw = await run(
    config.pdftotext.bin,
    args,
    timeoutMs,
    '请先执行 brew install poppler，或通过 PDFTOTEXT_BIN 指定完整路径',
  );
  const pageTexts = splitPages(raw, pages).map(cleanTextLayer);

  if (!config.ocr.enabled) {
    return { text: pageTexts.join(FORM_FEED).trim(), meta: { source: filePath, engine: 'pdftotext' } };
  }

  const weak = pageTexts.map((text, index) => ({ text, page: index + 1 })).filter((p) => shouldUseOcrForText(p.text));
  if (weak.length === 0) {
    return { text: pageTexts.join(FORM_FEED).trim(), meta: { source: filePath, engine: 'pdftotext' } };
  }

  // maxPages 是「最多 OCR 多少页」的自保上限：超大扫描件全量 OCR 会把本机占满，
  // 文字层照常全量保留，被跳过的页在日志里点名，便于排查为什么缺内容
  const targets = weak.slice(0, config.ocr.maxPages);
  if (weak.length > targets.length) {
    logger.warn(
      `[ocr] ${filePath}：${weak.length} 页需要 OCR，超过 OCR_MAX_PAGES=${config.ocr.maxPages}，` +
        `跳过第 ${weak.slice(targets.length).map((p) => p.page).join(', ')} 页`,
    );
  }

  const dir = await mkdtemp(join(tmpdir(), 'rag-ts-study-ocr-'));
  const ctx: OcrPageContext = {
    filePath,
    dir,
    dpi: effectiveOcrDpi(targets.length),
    deadline: Date.now() + config.ocr.timeoutMs,
  };
  try {
    logger.info(`[ocr] ${filePath}：共 ${pages} 页，其中 ${targets.length} 页文字层不可用，走 OCR 兜底`);
    const ocrTexts = await mapWithConcurrency(targets, config.ocr.concurrency, (target) => ocrPage(ctx, target.page));
    targets.forEach((target, index) => {
      pageTexts[target.page - 1] = pickBetterPageText(target.text, ocrTexts[index]);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  return {
    text: pageTexts.join(FORM_FEED).trim(),
    meta: {
      source: filePath,
      engine: targets.length === pages ? 'tesseract' : 'pdftotext+ocr',
      ocrPages: targets.length,
      pages,
    },
  };
}
