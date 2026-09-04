/**
 * 可入库的文件类型 —— 前端唯一事实源。
 *
 * 必须与服务端 `src/services/document.ts` 的 `SUPPORTED_EXTENSIONS` 保持一致：
 * 前端收窄了会让后端已支持的格式点不进来（历史上顶栏「导入文档」就漏掉了
 * .html/.csv/.xml/.doc/.ppt/.pptx，同一个 .pptx 从「添加来源」能传、从顶栏不能）；
 * 前端放宽了则是把解析失败推迟到上传之后才报错。
 */
export const SUPPORTED_EXTENSIONS = [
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
] as const;

/** `<input type="file" accept>` 的值 */
export const SUPPORTED_ACCEPT = SUPPORTED_EXTENSIONS.join(',');

/** 报错文案里那串「仅支持 …」，与上面的列表同源，不会再各写各的 */
export const SUPPORTED_LABEL = SUPPORTED_EXTENSIONS.map((ext) => ext.slice(1)).join(' / ');

/** 拖拽区提示语用的短列表：全列 18 项会把两行提示撑爆，只点出最常用的几种 */
export const SUPPORTED_LABEL_SHORT = 'PDF / 图片 / DOCX / PPTX / HTML / CSV / MD / TXT';

/** 按扩展名判断文件是否可入库（与服务端 `isSupported` 同一套规则） */
export function isSupportedFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}
