import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { config } from '../config.js';
import type { PdfParseResult } from '../types.js';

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

function pageBatches(pageCount: number): number[][] {
  if (pageCount <= 40) return [[...Array(pageCount).keys()].map((i) => i + 1)];
  const batchSize = pageCount > 120 ? 12 : 20;
  const batches: number[][] = [];
  for (let start = 1; start <= pageCount; start += batchSize) {
    const end = Math.min(start + batchSize - 1, pageCount);
    const batch: number[] = [];
    for (let page = start; page <= end; page += 1) batch.push(page);
    batches.push(batch);
  }
  return batches;
}

async function withSplitPdfSegments<T>(
  filePath: string,
  maxPagesPerSegment: number,
  handler: (segments: string[]) => Promise<T>,
): Promise<T> {
  const pages = await pageCount(filePath);
  if (pages <= maxPagesPerSegment) {
    return handler([filePath]);
  }

  const workDir = await mkdtemp(join(tmpdir(), 'rag-ts-study-pdf-split-'));
  const splitDir = join(workDir, 'pages');
  await mkdir(splitDir, { recursive: true });
  const segments: string[] = [];

  try {
    await run(
      'pdfseparate',
      [resolve(filePath), join(splitDir, 'page-%d.pdf')],
      config.ocr.timeoutMs,
      'PDF 分割依赖 Poppler，请执行 brew install poppler',
    );

    const pageFiles = (await readdir(splitDir))
      .filter((name) => /^page-\d+\.pdf$/i.test(name))
      .sort((a, b) => Number(a.match(/(\d+)/)?.[1] ?? 0) - Number(b.match(/(\d+)/)?.[1] ?? 0));

    if (pageFiles.length !== pages) {
      throw new Error(`[pdf] 拆页后页数不一致：期望 ${pages}，实际 ${pageFiles.length}`);
    }

    for (let start = 0; start < pageFiles.length; start += maxPagesPerSegment) {
      const selected = pageFiles.slice(start, start + maxPagesPerSegment);
      const segmentPath = join(workDir, `segment-${start + 1}.pdf`);
      await run(
        'pdfunite',
        [...selected.map((name) => join(splitDir, name)), segmentPath],
        config.ocr.timeoutMs,
        'PDF 分段合并依赖 Poppler 的 pdfunite；可执行 brew install poppler',
      );
      segments.push(segmentPath);
    }

    return await handler(segments);
  } finally {
    await Promise.all(segments.map((segment) => rm(segment, { force: true })));
    await rm(workDir, { recursive: true, force: true });
  }
}

function cleanOcrText(text: string): string {
  const lines = text
    .replace(/\r/g, '\n')
    .split(/\n+/)
    .map((line) => line.replace(/[\u0000\t ]+/g, ' ').trim())
    .filter((line) => line.length > 0);

  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const line of lines) {
    if (/^(?:page|页)\s*\d+$/i.test(line)) continue;
    if (/^\d{1,3}\s*(?:\/\s*\d{1,3}|of\s*\d{1,3})?$/i.test(line)) continue;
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

function shouldUseOcrForText(text: string): boolean {
  const cleaned = cleanOcrText(text);
  const compact = cleaned.replace(/\s+/g, ' ').trim();
  if (!compact) return true;

  const quality = computeOcrQualityScore(cleaned);
  const ratio = (cleaned.match(/[A-Za-z0-9\u4E00-\u9FFF]/g)?.length ?? 0) / Math.max(cleaned.length, 1);
  const words = cleaned.match(/[A-Za-z0-9\u4E00-\u9FFF]+/g)?.length ?? 0;
  return quality < config.ocr.minQualityScore || ratio < 0.35 || words < 8;
}

async function runTesseract(imagePath: string, psm: string | number = config.ocr.psm, dpi = config.ocr.dpi): Promise<string> {
  const psmValue = psm === 'auto' ? 6 : Number(psm);
  const safePsm = Number.isFinite(psmValue) ? psmValue : 6;
  const text = await run(
    config.ocr.tesseractBin,
    [resolve(imagePath), 'stdout', '-l', config.ocr.lang, '--psm', String(safePsm), '--dpi', String(Math.max(72, Math.round(dpi)))],
    config.ocr.timeoutMs,
    '请执行 brew install tesseract tesseract-lang；也可通过 TESSERACT_BIN 指定路径',
  );
  return cleanOcrText(text);
}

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

function detectPageOcrProfile(text: string): { psm: number; dpi: number; reason: string } {
  const cleaned = cleanOcrText(text);
  const compact = cleaned.replace(/\s+/g, ' ').trim();
  const lines = cleaned.split(/\n+/).filter(Boolean);
  const shortLineRatio = lines.filter((line) => line.length <= 3).length / Math.max(lines.length, 1);
  const tableLikely = /\|\s*[^|]+\|/.test(cleaned) || /\t/.test(cleaned) || /\d{1,2}\s*[:：]\s*\d/.test(cleaned) || /\s{2,}/.test(cleaned);
  const mixedLikely = compact.length > 0 && compact.length < 500 && (/[A-Za-z0-9\u4E00-\u9FFF]{1,3}\s+[A-Za-z0-9\u4E00-\u9FFF]{1,3}/.test(compact) || /[\u4E00-\u9FFF].*[A-Za-z]/.test(compact) || shortLineRatio > 0.4);
  const quality = computeOcrQualityScore(cleaned);

  if (tableLikely) {
    return { psm: Number(config.ocr.tablePsm), dpi: Math.max(config.ocr.dpi, Math.round(config.ocr.dpi * config.ocr.recheckDpiRatio)), reason: 'table' };
  }
  if (mixedLikely || quality < config.ocr.minQualityScore) {
    return { psm: Number(config.ocr.fallbackPsm), dpi: Math.max(config.ocr.dpi, Math.round(config.ocr.dpi * config.ocr.recheckDpiRatio)), reason: 'mixed' };
  }
  return { psm: Number(config.ocr.psm), dpi: config.ocr.dpi, reason: 'body' };
}

function chooseBetterOcrResult(primary: string, fallback: string): string {
  if (!primary) return fallback;
  if (!fallback) return primary;

  const primaryScore = computeOcrQualityScore(primary);
  const fallbackScore = computeOcrQualityScore(fallback);
  const delta = Math.abs(primaryScore - fallbackScore);
  const threshold = Math.max(primaryScore, fallbackScore) * 0.15;

  if (delta <= threshold) {
    return mergeOcrResults(primary, fallback);
  }
  return fallbackScore > primaryScore ? fallback : primary;
}

async function parsePdfSingle(filePath: string): Promise<PdfParseResult> {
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
  const text = cleanOcrText(raw.replace(/\u0000/g, ''));
  if (!config.ocr.enabled) {
    return { text, meta: { source: filePath, engine: 'pdftotext' } };
  }
  if (text && !shouldUseOcrForText(text)) {
    return { text, meta: { source: filePath, engine: 'pdftotext' } };
  }

  const ocrText = cleanOcrText(await ocrPdf(filePath));
  const merged = mergeOcrResults(text, ocrText);
  return { text: merged || text, meta: { source: filePath, engine: merged && text ? 'pdftotext+ocr' : 'tesseract' } };
}

async function ocrPdfSingle(filePath: string): Promise<string> {
  const pages = await pageCount(filePath);
  const dir = await mkdtemp(join(tmpdir(), 'rag-ts-study-ocr-'));
  const deadline = Date.now() + config.ocr.timeoutMs;
  const output: string[] = [];
  const dpi = effectiveOcrDpi(pages);
  try {
    for (const batch of pageBatches(pages)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`[ocr] PDF OCR 超时（${config.ocr.timeoutMs}ms）`);

      let index = 0;
      const workers = Array.from({ length: Math.min(4, batch.length) }, async () => {
        while (index < batch.length) {
          const page = batch[index++];
          const pageRemaining = deadline - Date.now();
          if (pageRemaining <= 0) throw new Error(`[ocr] PDF OCR 超时（${config.ocr.timeoutMs}ms）`);

          const prefix = join(dir, `page-${page}`);
          await run(
            config.ocr.pdftoppmBin,
            ['-f', String(page), '-l', String(page), '-r', String(dpi), '-png', resolve(filePath), prefix],
            Math.min(pageRemaining, remaining),
            'OCR 依赖 Poppler，请执行 brew install poppler，或通过 OCR_PDFTOPPM_BIN 指定路径',
          );
          const image = (await readdir(dir)).find((name) => name.startsWith(`page-${page}-`) && name.endsWith('.png'));
          if (!image) throw new Error(`[ocr] 无法渲染 PDF 第 ${page} 页`);

          const imagePath = join(dir, image);
          const primaryDpi = dpi;
          let text = await runTesseract(imagePath, config.ocr.psm, primaryDpi);
          const profile = detectPageOcrProfile(text);
          if (shouldUseOcrForText(text) || profile.reason !== 'body') {
            const fallbackPsm = Number(profile.psm || config.ocr.fallbackPsm);
            const recalcDpi = Math.max(primaryDpi, Math.round(primaryDpi * config.ocr.recheckDpiRatio));
            const fallback = await runTesseract(imagePath, fallbackPsm, recalcDpi);
            text = chooseBetterOcrResult(text, fallback);
          }
          if (text) output.push(text);
          await rm(imagePath, { force: true });
        }
      });

      await Promise.all(workers);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return output.join('\n\n');
}

export async function parseImage(filePath: string): Promise<PdfParseResult> {
  if (!config.ocr.enabled) {
    return { text: '', meta: { source: filePath, engine: 'tesseract-disabled' } };
  }

  let text = await runTesseract(filePath, config.ocr.psm, config.ocr.dpi);
  const profile = detectPageOcrProfile(text);
  if (shouldUseOcrForText(text) || profile.reason !== 'body') {
    const fallbackDpi = Math.max(config.ocr.dpi, Math.round(config.ocr.dpi * config.ocr.recheckDpiRatio));
    const fallback = await runTesseract(filePath, Number(profile.psm || config.ocr.fallbackPsm), fallbackDpi);
    text = chooseBetterOcrResult(text, fallback);
  }

  return { text, meta: { source: filePath, engine: 'tesseract-image' } };
}

/**
 * 图片型 PDF 的兜底路径。大文件会先按页数分段，避免单次渲染 / OCR 触发超时。
 */
async function ocrPdf(filePath: string): Promise<string> {
  const pages = await pageCount(filePath);
  if (pages <= config.ocr.maxPages) return ocrPdfSingle(filePath);

  const parts = await withSplitPdfSegments(filePath, config.ocr.maxPages, async (segments) => {
    const outputs = await Promise.all(segments.map(async (segment) => ocrPdfSingle(segment)));
    return outputs.filter(Boolean).join('\n\n');
  });
  return parts;
}

/**
 * 先调用 poppler 的 pdftotext 提取文字层；为空时再走图片型 PDF 的 OCR 回退。
 * 对页数超过 OCR_MAX_PAGES 的 PDF，自动按页范围拆分成多个小段分别处理，避免单文件超时。
 */
export async function parsePdf(filePath: string): Promise<PdfParseResult> {
  const pages = await pageCount(filePath);
  if (pages <= config.ocr.maxPages) {
    return parsePdfSingle(filePath);
  }

  const combined = await withSplitPdfSegments(filePath, config.ocr.maxPages, async (segments) => {
    const parts = await Promise.all(
      segments.map(async (segment, index) => {
        const result = await parsePdfSingle(segment);
        const section = result.text.trim();
        if (!section) return '';
        return `\n\n--- PDF 分段 ${index + 1}/${segments.length} ---\n${section}`;
      }),
    );
    return {
      text: parts.filter(Boolean).join('\n\n').trim(),
      meta: { source: filePath, engine: 'pdftotext-split' },
    } satisfies PdfParseResult;
  });

  return combined;
}
