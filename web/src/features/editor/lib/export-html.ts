import { buildPageSetupCss, buildPrintCss, type PageSetup } from '@/features/editor/lib/page-setup';
import {
  hasRunningContent,
  renderRunningText,
  type RunningBox,
  type RunningContext,
} from '@/features/editor/lib/running-head';

/**
 * 把正文 HTML + 页面设置拼成一份可独立打开、可直接打印的 HTML 文档。
 *
 * 抽成纯函数（不碰 editor、不碰 DOM）有两个好处：导出路径可以在 Node 里跑脚本验证，
 * 页面设置与字体是否真的落到导出产物上，不必靠肉眼看下载下来的文件。
 */

/** 导出文档的骨架样式：纸张观感与页眉页脚，排版细节交给 buildPageSetupCss */
const EXPORT_BASE_CSS = `
  body { margin: 0; padding: 24px 12px; background: #eceef2; color: #1a1d24; }
  /* 刻意不设 max-width：纸宽是 mm、页边距 padding 也是 mm，一旦让纸被窗口压窄，
     padding 却纹丝不动，被压掉的全是版心——正文会比页面设置声明的窄一大截。
     和编辑器里的 .ed-paper 同一取舍：保住版心，装不下时让页面横向滚动。 */
  .ed-doc {
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    width: var(--ed-page-w);
    min-height: var(--ed-page-h);
    margin: 0 auto;
    padding: var(--ed-page-mt) var(--ed-page-mr) var(--ed-page-mb) var(--ed-page-ml);
    background: var(--ed-paper-bg, #fff);
    box-shadow: 0 8px 30px rgba(24,30,60,.14);
  }
  /* 正文吃掉页眉页脚之间剩下的高度，页脚才落在纸的底部——「页脚距边界」才有意义 */
  .ed-body { flex: 1 1 auto; min-width: 0; }
  /* 三格网格 / 字号 / 颜色 / 分隔线开关都来自 buildPageSetupCss，这里只留位置与配色变量 */
  .ed-run { flex: none; color: #8a8f9c; --ed-run-line: #e3e5ec; }
  .ed-run-header { margin-bottom: 10px; }
  .ed-run-footer { margin-top: 14px; }
  .ed-body img { max-width: 100%; height: auto; border-radius: 8px; margin: 4px 0; display: block; }
  .ed-body table { border-collapse: collapse; table-layout: fixed; width: 100%; margin: 0 0 12px; }
  .ed-body th, .ed-body td { border: 1px solid #d8dae2; padding: 8px 12px; vertical-align: top; }
  .ed-body th { background: #f4f5f8; font-weight: 700; text-align: left; }
  .ed-body blockquote { border-left: 3px solid #5b54d6; padding: 6px 16px; margin: 0 0 14px; color: #575c6b; background: #f1f0fc; border-radius: 0 6px 6px 0; }
  .ed-body pre { background: #1e2230; color: #e6e8f0; padding: 14px 18px; border-radius: 6px; overflow-x: auto; margin: 0 0 12px; }
  .ed-body code { background: #f0f1f5; border: 1px solid #e3e5ec; padding: 2px 6px; border-radius: 5px; font-family: "SF Mono", "JetBrains Mono", Menlo, monospace; font-size: .86em; }
  .ed-body pre code { background: transparent; border: 0; color: inherit; padding: 0; }
  .ed-body hr { border: none; border-top: 1px solid #d8dae2; margin: 20px 0; }
  .ed-body a { color: #5b54d6; text-decoration: underline; text-underline-offset: 2px; }
`;

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

/** 一条页眉/页脚：三格各自求值再转义；三格全空时整条不输出，免得版心凭空少一行 */
function runningBox(box: RunningBox, kind: 'header' | 'footer', ctx: RunningContext): string {
  if (!hasRunningContent(box)) return '';
  const slots = (['left', 'center', 'right'] as const)
    .map((slot) => `<span class="ed-run-${slot}">${escapeHtml(renderRunningText(box[slot], ctx))}</span>`)
    .join('');
  return `<div class="ed-run ed-run-${kind}">${slots}</div>`;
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
  /** 页眉页脚字段的求值上下文；不给就退回一份中性默认值 */
  context?: RunningContext;
}

const FALLBACK_CONTEXT: RunningContext = { title: '未命名文档', project: '', page: 1, pages: 1 };

export function buildExportHtml(setup: PageSetup, bodyHtml: string, options: ExportOptions = {}): string {
  const ctx = options.context ?? FALLBACK_CONTEXT;
  // 导出文件的 <title> 默认跟着文档名走：存到本地之后，标签页上显示的才是「这是哪份文档」
  const title = options.title ?? (ctx.title || 'Agent Editor 导出');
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
    // 纸张几何整个交给 @page：再留一层 mm padding 就会和页边距叠加，打出来的版心少一圈
    '  body { padding: 0; background: #fff; }',
    '  .ed-doc { display: block; width: auto; min-height: 0; padding: 0; margin: 0; border: 0; box-shadow: none; background: none; }',
    // 页眉/页脚「距边界」是靠顶进 padding 实现的；padding 归零后那份负外边距会把它们挤出纸面
    // !important：屏幕上那条规则带了 :not([data-paper-view]) 属性选择器，特异性比这里高
    '  .ed-doc > .ed-run-header { margin-top: 0 !important; }',
    '  .ed-doc > .ed-run-footer { margin-bottom: 0 !important; }',
    '}',
    '</style>',
    '</head>',
    '<body>',
    '<div class="ed-doc">',
    runningBox(setup.layout.header, 'header', ctx),
    `<div class="ed-body">${bodyHtml}</div>`,
    runningBox(setup.layout.footer, 'footer', ctx),
    '</div>',
    '</body>',
    '</html>',
  ]
    .filter(Boolean)
    .join('\n');
}
