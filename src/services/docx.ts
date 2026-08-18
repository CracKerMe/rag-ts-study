import mammoth from 'mammoth';

export interface DocxParseResult {
  /** 纯文本（用于入库 / 分块 / 召回） */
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
  return { text: raw.value.trim(), html: html.value };
}
