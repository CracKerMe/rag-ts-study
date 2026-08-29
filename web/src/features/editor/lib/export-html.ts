import { buildPageSetupCss, buildPrintCss, type PageSetup, type RunningBox } from '@/features/editor/lib/page-setup';

/**
 * 把正文 HTML + 页面设置拼成一份可独立打开、可直接打印的 HTML 文档。
 *
 * 抽成纯函数（不碰 editor、不碰 DOM）有两个好处：导出路径可以在 Node 里跑脚本验证，
 * 页面设置与字体是否真的落到导出产物上，不必靠肉眼看下载下来的文件。
 */

/** 导出文档的骨架样式：纸张观感与页眉页脚，排版细节交给 buildPageSetupCss */
const EXPORT_BASE_CSS = `
  body { margin: 0; padding: 24px 12px; background: #eceef2; color: #1a1d24; }
  .ed-doc { box-sizing: border-box; width: var(--ed-page-w); max-width: 100%; min-height: var(--ed-page-h); margin: 0 auto; padding: var(--ed-page-mt) var(--ed-page-mr) var(--ed-page-mb) var(--ed-page-ml); background: var(--ed-paper-bg, #fff); box-shadow: 0 8px 30px rgba(24,30,60,.14); }
  .ed-run { color: #8a8f9c; font-size: 11px; }
  .ed-run-header { margin-bottom: 10px; padding-bottom: 6px; border-bottom: 1px solid #e3e5ec; }
  .ed-run-footer { margin-top: 14px; padding-top: 6px; border-top: 1px solid #e3e5ec; }
  .ed-body img { max-width: 100%; height: auto; }
  .ed-body table { border-collapse: collapse; width: 100%; }
  .ed-body th, .ed-body td { border: 1px solid #d8dae2; padding: 8px 12px; vertical-align: top; }
  .ed-body th { background: #f4f5f8; }
  .ed-body blockquote { border-left: 3px solid #5b54d6; padding: 6px 16px; color: #575c6b; }
  .ed-body pre { background: #1e2230; color: #e6e8f0; padding: 14px 18px; border-radius: 6px; overflow-x: auto; }
  .ed-body code { font-family: "SF Mono", Menlo, monospace; font-size: .86em; }
  .ed-body a { color: #5b54d6; }
`;

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

function runningBox(box: RunningBox, cls: string): string {
  if (!box.enabled || !box.text.trim()) return '';
  return `<div class="${cls}" style="text-align:${box.align}">${escapeHtml(box.text)}</div>`;
}

/**
 * 收集这份文档实际用到的字体族：页面设置里的正文/标题/默认字体，
 * 加上正文里 <span style="font-family:…"> 逐段设的字体。
 * 导出时写进一条注释，方便对方（或我们自己）核对「这份文件依赖哪些字体」。
 */
export function collectUsedFonts(setup: PageSetup, bodyHtml: string): string[] {
  const { typography } = setup;
  const fromSetup = [
    typography.baseFontFamily,
    typography.body.fontFamily,
    typography.headings.h1.fontFamily,
    typography.headings.h2.fontFamily,
    typography.headings.h3.fontFamily,
  ];
  // 编辑器序列化出来的 style 属性里，字体栈的引号是 &quot; ——
  // 实体本身以分号结尾，不先还原就会在第一个 &quot; 处把字体名截断成 "&quot"
  const decoded = bodyHtml.replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const inline: string[] = [];
  for (const m of decoded.matchAll(/font-family:\s*((?:"[^"]*"|'[^']*'|[^;"'])+)/gi)) {
    if (m[1]) inline.push(m[1].trim());
  }
  return [...new Set([...fromSetup, ...inline].map((s) => s.trim()).filter(Boolean))];
}

export interface ExportOptions {
  title?: string;
}

export function buildExportHtml(setup: PageSetup, bodyHtml: string, options: ExportOptions = {}): string {
  const title = options.title ?? 'Agent Editor 导出';
  const fonts = collectUsedFonts(setup, bodyHtml);
  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="UTF-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeHtml(title)}</title>`,
    // 字体清单只做记录：本机没装的字体会按各自回退栈降级，写在这儿便于排查「导出后字体不对」
    fonts.length ? `<!-- fonts: ${fonts.map((f) => f.replace(/--+/g, '-')).join(' | ')} -->` : '',
    '<style>',
    EXPORT_BASE_CSS,
    buildPageSetupCss(setup, { scope: '.ed-doc', root: '.ed-body' }),
    '@media print {',
    buildPrintCss(setup),
    '.ed-doc { width: auto; min-height: 0; padding: 0; margin: 0; border: 0; box-shadow: none; }',
    '}',
    '</style>',
    '</head>',
    '<body>',
    '<div class="ed-doc">',
    runningBox(setup.layout.header, 'ed-run ed-run-header'),
    `<div class="ed-body">${bodyHtml}</div>`,
    runningBox(setup.layout.footer, 'ed-run ed-run-footer'),
    '</div>',
    '</body>',
    '</html>',
  ]
    .filter(Boolean)
    .join('\n');
}
