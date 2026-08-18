import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from '../config.js';
import type { PdfParseResult } from '../types.js';

function run(args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(config.pdftotext.bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);

    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        rejectPromise(
          new Error(
            `[pdftotext] 找不到可执行文件 "${config.pdftotext.bin}"，请先执行 brew install poppler，或通过 PDFTOTEXT_BIN 指定完整路径`,
          ),
        );
      } else {
        rejectPromise(err);
      }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolvePromise(stdout);
      else rejectPromise(new Error(`[pdftotext] 提取失败 (exit ${code}): ${stderr.slice(0, 500)}`));
    });
  });
}

/**
 * 调用 poppler 的 pdftotext 提取 PDF 文本（PDF 文本提取的事实标准）。
 * 能力边界：仅对「含文字层」的 PDF 有效，纯扫描件（图片型 PDF）无法提取，需 OCR 引擎（如 tesseract）。
 */
export async function parsePdf(filePath: string): Promise<PdfParseResult> {
  const { layout, timeoutMs } = config.pdftotext;

  const args = ['-enc', 'UTF-8'];
  if (layout) args.push('-layout');
  args.push(resolve(filePath), '-'); // '-' 表示输出到 stdout

  const raw = await run(args, timeoutMs);
  const text = raw.replace(/\u0000/g, '').trim();
  return { text, meta: { source: filePath, engine: 'pdftotext' } };
}
