import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import MarkdownIt from 'markdown-it';
import { parsePdf } from './pdftotext.js';
import { parseDocx } from './docx.js';
import { plainTextToMarkdown } from './outline.js';

const md = new MarkdownIt({ html: false, breaks: true, linkify: true });

/** 支持的文件扩展名（统一小写，含点） */
export const SUPPORTED_EXTENSIONS = new Set(['.pdf', '.docx', '.md', '.markdown', '.txt']);

export type DocumentFormat = 'pdf' | 'docx' | 'markdown' | 'text';

export interface ParsedDocument {
  /** 结构化文本（Markdown 形式，标题已还原为 `#`），用于分块 / 入库 / 召回 */
  text: string;
  /** 用于编辑器展示的 HTML（docx 走 mammoth 保真，md 走 markdown-it，txt/pdf 段落化） */
  html: string;
  format: DocumentFormat;
}

/** 判断文件是否支持（按扩展名） */
export function isSupported(filePath: string): boolean {
  return SUPPORTED_EXTENSIONS.has(extname(filePath).toLowerCase());
}

/** 解析任意支持格式的文件为 { text, html, format } */
export async function parseDocument(filePath: string): Promise<ParsedDocument> {
  const ext = extname(filePath).toLowerCase();

  if (ext === '.pdf') {
    const text = (await parsePdf(filePath)).text;
    // PDF 抽出来的是无结构纯文本，先按编号/常见章节名还原标题，否则分块后 heading 恒为空
    return { text: plainTextToMarkdown(text), html: plainToHtml(text), format: 'pdf' };
  }
  if (ext === '.docx') {
    const { text, html } = await parseDocx(filePath);
    return { text, html, format: 'docx' };
  }
  if (ext === '.md' || ext === '.markdown') {
    const text = await readFile(filePath, 'utf8');
    return { text, html: md.render(text), format: 'markdown' };
  }
  if (ext === '.txt') {
    const text = await readFile(filePath, 'utf8');
    return { text: plainTextToMarkdown(text), html: plainToHtml(text), format: 'text' };
  }
  throw new Error(`不支持的文件类型: ${ext}（仅支持 .pdf/.docx/.md/.markdown/.txt）`);
}

/** 纯文本 -> 段落化 HTML（用于 txt 与 pdf 提取文本的展示） */
function plainToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const trimmed = para.trim();
      if (!trimmed) return '';
      return `<p>${escapeHtml(trimmed).replace(/\n/g, '<br>')}</p>`;
    })
    .join('\n');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
