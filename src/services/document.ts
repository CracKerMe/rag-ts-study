import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import MarkdownIt from 'markdown-it';
import { JSDOM } from 'jsdom';
import { parseImage, parsePdf } from './pdftotext.js';
import { parseDocx } from './docx.js';
import { plainTextToMarkdown } from './outline.js';

const execFileAsync = promisify(execFile);

const md = new MarkdownIt({ html: false, breaks: true, linkify: true });

/** 支持的文件扩展名（统一小写，含点） */
export const SUPPORTED_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.bmp',
  '.gif',
  '.webp',
  '.html',
  '.htm',
  '.csv',
  '.xml',
  '.doc',
  '.docx',
  '.ppt',
  '.pptx',
  '.md',
  '.markdown',
  '.txt',
]);

export type DocumentFormat = 'pdf' | 'image' | 'html' | 'csv' | 'xml' | 'office' | 'docx' | 'markdown' | 'text';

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

/**
 * 报错文案里那串「仅支持 …」，由 SUPPORTED_EXTENSIONS 直接推导。
 * 手写的副本迟早会和真实支持列表脱节——上传接口曾经一直在报一份少了 6 种格式的旧列表。
 */
export const supportedExtensionsLabel = [...SUPPORTED_EXTENSIONS].join(' / ');

/** 解析任意支持格式的文件为 { text, html, format } */
function htmlToMarkdown(raw: string): string {
  const doc = new JSDOM(raw).window.document;
  const text = Array.from(doc.body?.querySelectorAll('h1, h2, h3, h4, h5, h6, p, li, tr, td, th, pre, code') ?? [])
    .map((node) => {
      const value = node.textContent?.replace(/\s+/g, ' ').trim();
      if (!value) return '';
      if (/^(h[1-6])$/i.test(node.tagName)) return `${'#'.repeat(Number(node.tagName.slice(1)))} ${value}`;
      if (node.tagName === 'LI') return `- ${value}`;
      if (node.tagName === 'PRE' || node.tagName === 'CODE') return `\n\n\`\`\`\n${value}\n\`\`\`\n`;
      if (node.tagName === 'TR') return `${value}\n`;
      return `${value}\n\n`;
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text || plainTextToMarkdown(raw.replace(/<[^>]+>/g, ' '));
}

function csvToMarkdown(raw: string): string {
  const rows = raw
    .split(/\r?\n/)
    .map((line) => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((cell) => cell.replace(/^"|"$/g, '').trim()));
  const filtered = rows.filter((row) => row.some((cell) => cell.length > 0));
  if (filtered.length === 0) return '';
  const maxColumns = Math.max(...filtered.map((row) => row.length));
  const normalized = filtered.map((row) => {
    const cells = Array.from({ length: maxColumns }, (_, index) => row[index] ?? '');
    return `| ${cells.join(' | ')} |`;
  });
  const header = normalized[0];
  const divider = `| ${Array.from({ length: maxColumns }, () => '---').join(' | ')} |`;
  return [header, divider, ...normalized.slice(1)].join('\n');
}

function xmlToMarkdown(raw: string): string {
  const doc = new JSDOM(raw, { contentType: 'application/xml' }).window.document;
  const texts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const value = node.textContent?.trim();
      if (value) texts.push(value);
      return;
    }
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  walk(doc);
  return texts
    .map((text) => text.replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('\n\n')
    .trim();
}

async function parseLegacyOffice(filePath: string): Promise<string> {
  // 旧版 Office 转换器都是可选的外部依赖：优先用各系统 PATH 里已有的命令。
  // 输出目录用 os.tmpdir()，不能写死 /tmp——Windows 上没有这个目录。
  const outdir = tmpdir();
  const candidates = [
    ['antiword', [filePath]],
    ['catdoc', [filePath]],
    ['libreoffice', ['--headless', '--convert-to', 'txt:Text', '--outdir', outdir, filePath]],
    ['soffice', ['--headless', '--convert-to', 'txt:Text', '--outdir', outdir, filePath]],
    ['ppttotext', [filePath]],
  ] as const;

  for (const [bin, args] of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, args, { timeout: 45_000, maxBuffer: 10 * 1024 * 1024 });
      const text = String(stdout ?? '').trim();
      if (text) return text;
    } catch {
      // 某些环境没有安装该命令，继续回退到纯文本读取
    }
  }

  const raw = await readFile(filePath);
  const text = raw.toString('latin1').replace(/\0/g, '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
  return text.trim();
}

export async function parseDocument(filePath: string): Promise<ParsedDocument> {
  const ext = extname(filePath).toLowerCase();

  if (ext === '.pdf') {
    const text = (await parsePdf(filePath)).text;
    // PDF 抽出来的是无结构纯文本，先按编号/常见章节名还原标题，否则分块后 heading 恒为空
    return { text: plainTextToMarkdown(text), html: plainToHtml(text), format: 'pdf' };
  }
  if (['.png', '.jpg', '.jpeg', '.bmp', '.gif', '.webp'].includes(ext)) {
    const text = (await parseImage(filePath)).text;
    return { text: plainTextToMarkdown(text), html: plainToHtml(text), format: 'image' };
  }
  if (ext === '.html' || ext === '.htm') {
    const text = await readFile(filePath, 'utf8');
    return { text: htmlToMarkdown(text), html: text, format: 'html' };
  }
  if (ext === '.csv') {
    const text = await readFile(filePath, 'utf8');
    const markdown = csvToMarkdown(text);
    return { text: markdown || plainTextToMarkdown(text), html: plainToHtml(markdown || text), format: 'csv' };
  }
  if (ext === '.xml') {
    const text = await readFile(filePath, 'utf8');
    return { text: xmlToMarkdown(text), html: plainToHtml(xmlToMarkdown(text)), format: 'xml' };
  }
  if (ext === '.doc' || ext === '.ppt' || ext === '.pptx') {
    const text = await parseLegacyOffice(filePath);
    return { text: plainTextToMarkdown(text), html: plainToHtml(text), format: 'office' };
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
  throw new Error(`不支持的文件类型: ${ext}（仅支持 ${supportedExtensionsLabel}）`);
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
