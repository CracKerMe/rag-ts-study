import mammoth from 'mammoth';
import { htmlToMarkdown, plainTextToMarkdown } from './outline.js';

export interface DocxParseResult {
  /** 由保真 HTML 还原出的 Markdown（保留 Word 标题层级，用于入库 / 分块 / 召回） */
  text: string;
  /** 保真 HTML（用于编辑器直接展示，保留标题/列表/加粗等结构） */
  html: string;
}

/**
 * 解析 .docx：mammoth 提取纯文本 + 保真 HTML。
 * docx 本质是 zip + XML，mammoth 为纯 JS 实现，无需本机依赖。
 */
export async function parseDocx(filePath: string): Promise<DocxParseResult> {
  const [raw, html] = await Promise.all([
    mammoth.extractRawText({ path: filePath }),
    mammoth.convertToHtml({ path: filePath }),
  ]);
  // Word 的「标题 N」样式只在 HTML 里体现（h1~h6），extractRawText 会把结构抹平，
  // 因此入库文本以 HTML 还原出的 Markdown 为准，纯文本仅作兜底。
  // 再补一轮启发式：不少 Word 文档不用「标题」样式，只手写「1. 概述」这类编号标题
  const markdown = plainTextToMarkdown(htmlToMarkdown(html.value));
  return { text: markdown || raw.value.trim(), html: html.value };
}
