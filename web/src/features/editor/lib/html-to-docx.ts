import {
  AlignmentType,
  BorderStyle,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LineRuleType,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  VerticalAlign,
  WidthType,
  convertMillimetersToTwip,
  type IParagraphOptions,
} from 'docx';

import { docxFont } from '@/features/editor/lib/fonts';
import type { BlockStyle, PageSetup } from '@/features/editor/lib/page-setup';

/**
 * 正文 HTML → docx 段落 / 表格。
 *
 * 编辑器里排版是 CSS（页面设置编译出选择器规则），Word 里没有选择器这回事——
 * 每一段的字体、字号、行距、缩进都得**逐段写死**在段落属性里。所以这里做的事，
 * 本质是把 buildPageSetupCss 的那套层叠关系提前算好、摊平到每一个段落上。
 *
 * 层叠顺序和浏览器保持一致：页面设置的段落级样式（正文 / h1-h3）打底，
 * 行内 <span style> / <strong> 之类再覆盖上去——用户在编辑器里手动改过的字号颜色，
 * 到了 Word 里仍然是他改过的那个值。
 */

/* ---------------- 单位换算 ---------------- */

/** pt → 半磅（docx 的字号单位） */
const halfPt = (pt: number): number => Math.round(pt * 2);
/** pt → 缇（twip，1/20 pt，docx 的长度单位） */
const twip = (pt: number): number => Math.round(pt * 20);
/** 「字符」缩进 → 缇：一个字符就是该段自身字号的一个 em，和 Word 的字符缩进同义 */
const charsToTwip = (chars: number, fontSizePt: number): number => Math.round(chars * fontSizePt * 20);

/** CSS 颜色 → docx 的 RRGGBB（不带 #）；认不出来就返回 undefined，让 Word 用继承值 */
export function docxColor(css: string): string | undefined {
  const value = css.trim();
  if (!value) return undefined;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex?.[1]) {
    const h = hex[1];
    return (h.length === 3 ? h.split('').map((c) => c + c).join('') : h).toUpperCase();
  }
  const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(value);
  if (rgb) {
    return [rgb[1], rgb[2], rgb[3]]
      .map((n) => Number(n).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
  }
  return undefined;
}

/** CSS 长度 → pt；px 按 96dpi 折算，em/rem 相对给定基准 */
export function cssToPt(value: string, basePt: number): number | undefined {
  const m = /^(-?[\d.]+)\s*(pt|px|em|rem)?$/.exec(value.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  switch (m[2]) {
    case 'px':
      return (n * 72) / 96;
    case 'em':
    case 'rem':
      return n * basePt;
    default:
      return n;
  }
}

const ALIGN: Record<BlockStyle['align'], (typeof AlignmentType)[keyof typeof AlignmentType]> = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
  justify: AlignmentType.BOTH,
};

/* ---------------- 段落级样式 ---------------- */

/**
 * 把页面设置里的一套段落样式翻成 docx 段落属性。
 * 行距用 AUTO + 240 的倍数：240 缇 = 单倍行距，Word 就是这么表达倍数行距的。
 */
export function paragraphOptions(style: BlockStyle): IParagraphOptions {
  const hanging = Math.max(0, -style.firstLineIndentChars);
  return {
    alignment: ALIGN[style.align],
    spacing: {
      before: twip(style.spaceBeforePt),
      after: twip(style.spaceAfterPt),
      line: Math.round(style.lineHeight * 240),
      lineRule: LineRuleType.AUTO,
    },
    indent: {
      left: charsToTwip(style.indentLeftChars + hanging, style.fontSizePt),
      right: charsToTwip(style.indentRightChars, style.fontSizePt),
      ...(style.firstLineIndentChars >= 0
        ? { firstLine: charsToTwip(style.firstLineIndentChars, style.fontSizePt) }
        : { hanging: charsToTwip(hanging, style.fontSizePt) }),
    },
    keepNext: style.keepWithNext,
    pageBreakBefore: style.pageBreakBefore,
  };
}

/** 段落样式里属于「字」的那部分，作为该段所有 run 的叠加起点 */
export function runOptions(style: BlockStyle, baseFont: string): InlineStyle {
  const font = docxFont(style.fontFamily || baseFont);
  return {
    size: halfPt(style.fontSizePt),
    bold: style.bold,
    italics: style.italic,
    ...(style.underline ? { underline: { type: UnderlineType.SINGLE } } : {}),
    ...(style.color ? { color: docxColor(style.color) } : {}),
    ...(font ? { font } : {}),
    ...(style.letterSpacingEm ? { characterSpacing: twip(style.letterSpacingEm * style.fontSizePt) } : {}),
  };
}

/* ---------------- 行内 ---------------- */

/**
 * 沿 DOM 往下走时累积的行内样式。
 *
 * 刻意不复用 IRunOptions：它的字段全是 readonly（docx 的 run 一旦构造就不可变），
 * 而这里恰恰要一层层往上叠。列成一个可写的白名单，也顺带说清「我们支持哪些行内样式」。
 */
interface InlineStyle {
  size?: number;
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  underline?: { type: (typeof UnderlineType)[keyof typeof UnderlineType] };
  color?: string;
  font?: { ascii: string; eastAsia: string };
  shading?: { type: (typeof ShadingType)[keyof typeof ShadingType]; fill: string };
  characterSpacing?: number;
  superScript?: boolean;
  subScript?: boolean;
  /** 链接目标：遇到 <a> 时记下，产出 run 时包一层 ExternalHyperlink */
  href?: string;
}

const MONO = { ascii: 'Consolas', eastAsia: 'Consolas' };

/** 把一个行内元素带来的样式叠加到上下文里 */
function applyInline(el: HTMLElement, ctx: InlineStyle, basePt: number): InlineStyle {
  const next: InlineStyle = { ...ctx };
  switch (el.tagName) {
    case 'STRONG':
    case 'B':
      next.bold = true;
      break;
    case 'EM':
    case 'I':
      next.italics = true;
      break;
    case 'U':
      next.underline = { type: UnderlineType.SINGLE };
      break;
    case 'S':
    case 'STRIKE':
    case 'DEL':
      next.strike = true;
      break;
    case 'SUB':
      next.subScript = true;
      break;
    case 'SUP':
      next.superScript = true;
      break;
    case 'CODE':
      next.font = MONO;
      next.shading = { type: ShadingType.CLEAR, fill: 'F2F3F7' };
      break;
    case 'A':
      next.href = el.getAttribute('href') ?? undefined;
      break;
    case 'MARK':
      next.shading = { type: ShadingType.CLEAR, fill: docxColor(el.style.backgroundColor || '#fff3a3') ?? 'FFF3A3' };
      break;
    default:
      break;
  }
  // 行内 style 一律后于标签生效：用户在编辑器里手动设的字体/字号/颜色优先级最高
  const { color, fontFamily, fontSize, backgroundColor } = el.style;
  if (color) next.color = docxColor(color) ?? next.color;
  if (fontFamily) next.font = docxFont(fontFamily) ?? next.font;
  if (fontSize) {
    const pt = cssToPt(fontSize, basePt);
    if (pt) next.size = halfPt(pt);
  }
  if (backgroundColor) {
    next.shading = { type: ShadingType.CLEAR, fill: docxColor(backgroundColor) ?? 'FFFFFF' };
  }
  return next;
}

/** 一段行内内容 → run 列表；<br> 变成下一段 run 的 break */
function inlineRuns(node: Node, ctx: InlineStyle, basePt: number): (TextRun | ExternalHyperlink)[] {
  const out: (TextRun | ExternalHyperlink)[] = [];
  let pendingBreaks = 0;

  const push = (text: string, style: InlineStyle): void => {
    if (!text && pendingBreaks === 0) return;
    const { href, ...runStyle } = style;
    const run = new TextRun({ ...runStyle, text, ...(pendingBreaks ? { break: pendingBreaks } : {}) });
    pendingBreaks = 0;
    out.push(href ? new ExternalHyperlink({ children: [run], link: href }) : run);
  };

  const walk = (current: Node, style: InlineStyle): void => {
    for (const child of Array.from(current.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        // ProseMirror 序列化出来的空白是有意义的，但换行/缩进不是——压成单个空格，和浏览器一致
        const text = (child.textContent ?? '').replace(/\s*\n\s*/g, ' ');
        if (text) push(text, style);
        continue;
      }
      if (!(child instanceof HTMLElement)) continue;
      if (child.tagName === 'BR') {
        pendingBreaks += 1;
        continue;
      }
      // Agent 未审阅提案的删除态：正文里那半份是旧文本，不该跟着导出
      if (child.classList.contains('ai-strike') || child.classList.contains('ai-ghost')) continue;
      walk(child, applyInline(child, style, basePt));
    }
  };

  walk(node, ctx);
  if (pendingBreaks) push('', ctx);
  return out;
}

/* ---------------- 块级 ---------------- */

export interface DocxBuildContext {
  setup: PageSetup;
  /** 图片解码结果：src → { data, width, height }，由调用方预先异步取好 */
  images: Map<string, { data: Uint8Array; width: number; height: number }>;
  /** 各级标题 / 列表用到的编号引用名 */
  numbering: { headings?: string; ordered: string; bullet: string };
  /** 版心宽度（缇），表格按它铺满 */
  contentWidthTwip: number;
}

const HEADING_TAGS = new Set(['H1', 'H2', 'H3']);

/** 找出这个块该用页面设置里的哪一套段落样式 */
function styleFor(tag: string, setup: PageSetup): BlockStyle {
  if (tag === 'H1') return setup.typography.headings.h1;
  if (tag === 'H2') return setup.typography.headings.h2;
  if (tag === 'H3') return setup.typography.headings.h3;
  return setup.typography.body;
}

/** 段落上的 text-align 内联样式（工具栏的对齐按钮写的就是它）覆盖页面设置的对齐 */
function alignOverride(el: HTMLElement): IParagraphOptions['alignment'] | undefined {
  const value = el.style.textAlign;
  if (!value) return undefined;
  return ALIGN[value as BlockStyle['align']];
}

function makeParagraph(
  el: HTMLElement,
  tag: string,
  ctx: DocxBuildContext,
  overrides: IParagraphOptions = {},
): Paragraph {
  const { setup } = ctx;
  const style = styleFor(tag, setup);
  const base = setup.typography.baseFontFamily;
  const runStyle = runOptions(style, base);
  // Word 内置的 HeadingN 样式自带蓝色（2E74B5）。用户没单独指定标题颜色时，
  // 这里必须显式写一个近黑色顶掉它，否则挂上标题样式的代价就是所有标题突然变蓝。
  if (HEADING_TAGS.has(tag) && !style.color) runStyle.color = '1A1D24';
  return new Paragraph({
    ...paragraphOptions(style),
    ...(alignOverride(el) ? { alignment: alignOverride(el) } : {}),
    ...overrides,
    children: inlineRuns(el, runStyle, style.fontSizePt),
  });
}

/** 表格单元格里的段落：不吃首行缩进和段前间距，否则每格首行都被顶下去 */
function cellParagraphs(cell: HTMLElement, ctx: DocxBuildContext): Paragraph[] {
  const style = ctx.setup.typography.body;
  const base = ctx.setup.typography.baseFontFamily;
  const blocks = Array.from(cell.children).filter((c): c is HTMLElement => c instanceof HTMLElement);
  const sources = blocks.length ? blocks : [cell];
  return sources.map(
    (block) =>
      new Paragraph({
        ...paragraphOptions(style),
        spacing: { before: 0, after: 0, line: Math.round(style.lineHeight * 240), lineRule: LineRuleType.AUTO },
        indent: { left: 0, right: 0, firstLine: 0 },
        ...(alignOverride(block) ? { alignment: alignOverride(block) } : {}),
        children: inlineRuns(block, { ...runOptions(style, base), bold: cell.tagName === 'TH' }, style.fontSizePt),
      }),
  );
}

function buildTable(table: HTMLElement, ctx: DocxBuildContext): Table {
  const border = { style: BorderStyle.SINGLE, size: 4, color: 'D8DAE2' };
  const rows = Array.from(table.querySelectorAll('tr')).map(
    (tr) =>
      new TableRow({
        children: Array.from(tr.children)
          .filter((c): c is HTMLElement => c instanceof HTMLElement)
          .map(
            (cell) =>
              new TableCell({
                children: cellParagraphs(cell, ctx),
                verticalAlign: VerticalAlign.TOP,
                ...(cell.tagName === 'TH' ? { shading: { type: ShadingType.CLEAR, fill: 'F4F5F8' } } : {}),
                ...(Number(cell.getAttribute('colspan')) > 1 ? { columnSpan: Number(cell.getAttribute('colspan')) } : {}),
                ...(Number(cell.getAttribute('rowspan')) > 1 ? { rowSpan: Number(cell.getAttribute('rowspan')) } : {}),
              }),
          ),
      }),
  );
  return new Table({
    rows,
    width: { size: ctx.contentWidthTwip, type: WidthType.DXA },
    borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
  });
}

function buildImage(img: HTMLImageElement, ctx: DocxBuildContext): Paragraph {
  const asset = ctx.images.get(img.getAttribute('src') ?? '');
  const style = ctx.setup.typography.body;
  if (!asset) {
    // 取不到的图片（外链跨域 / 已失效）不能静默消失，留一行可见的占位说明去处
    return new Paragraph({
      ...paragraphOptions(style),
      children: [new TextRun({ text: `［图片未能嵌入：${img.getAttribute('src') ?? '未知来源'}］`, italics: true, color: '8A8F9C' })],
    });
  }
  // 按版心宽度等比缩放：原图往往比纸还宽，照原尺寸放进去会顶出页面
  const maxWidthPx = (ctx.contentWidthTwip / 20 / 72) * 96;
  const scale = Math.min(1, maxWidthPx / asset.width);
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: twip(6), after: twip(6) },
    children: [
      new ImageRun({
        data: asset.data,
        type: 'png',
        transformation: { width: Math.round(asset.width * scale), height: Math.round(asset.height * scale) },
      }),
    ],
  });
}

/** 一个块级元素 → 一到多个 docx 块 */
function buildBlock(el: HTMLElement, ctx: DocxBuildContext, depth = 0): (Paragraph | Table)[] {
  const { setup } = ctx;
  const tag = el.tagName;

  if (HEADING_TAGS.has(tag)) {
    const level = Number(tag[1]) - 1;
    return [
      makeParagraph(el, tag, ctx, {
        // 挂 Word 内置的「标题 1/2/3」样式，图的是大纲级别：导航窗格能用、
        // 「插入 → 目录」能自动生成。纯手写段落属性排出来一样好看，但在 Word 眼里只是普通段落。
        heading: [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][level],
        ...(ctx.numbering.headings ? { numbering: { reference: ctx.numbering.headings, level } } : {}),
      }),
    ];
  }

  if (tag === 'P') return [makeParagraph(el, 'P', ctx)];

  if (tag === 'UL' || tag === 'OL') {
    const reference = tag === 'OL' ? ctx.numbering.ordered : ctx.numbering.bullet;
    // 任务清单在 DOM 里是 <ul data-type="taskList">，勾选框是 <input>，导出到 Word 里
    // 既没有勾也没有框。用 ☐ / ☑ 两个字符把状态带过去，比丢掉勾选状态强得多。
    const isTaskList = el.dataset.type === 'taskList';
    const out: (Paragraph | Table)[] = [];
    for (const li of Array.from(el.children)) {
      if (!(li instanceof HTMLElement) || li.tagName !== 'LI') continue;
      // <li> 里 tiptap 会包一层 <p>；嵌套列表则是 li 下面又挂一个 ul/ol
      const parts = Array.from(li.children).filter((c): c is HTMLElement => c instanceof HTMLElement);
      const textBlocks = parts.filter((c) => c.tagName !== 'UL' && c.tagName !== 'OL' && !(isTaskList && c.tagName === 'LABEL'));
      const nested = parts.filter((c) => c.tagName === 'UL' || c.tagName === 'OL');
      const style = setup.typography.body;
      out.push(
        new Paragraph({
          ...paragraphOptions(style),
          // 列表的缩进由编号定义给，段落自己的首行缩进要让位，否则和项目符号叠在一起
          indent: undefined,
          spacing: {
            before: twip(setup.typography.listItemSpacingPt),
            after: twip(setup.typography.listItemSpacingPt),
            line: Math.round(style.lineHeight * 240),
            lineRule: LineRuleType.AUTO,
          },
          numbering: { reference, level: Math.min(depth, 4) },
          children: [
            ...(isTaskList
              ? [new TextRun({ ...runOptions(style, setup.typography.baseFontFamily), text: li.dataset.checked === 'true' ? '☑ ' : '☐ ' })]
              : []),
            ...inlineRuns(
              textBlocks.length ? wrapAll(textBlocks) : li,
              runOptions(style, setup.typography.baseFontFamily),
              style.fontSizePt,
            ),
          ],
        }),
      );
      for (const list of nested) out.push(...buildBlock(list, ctx, depth + 1));
    }
    return out;
  }

  if (tag === 'BLOCKQUOTE') {
    const style = setup.typography.body;
    return Array.from(el.children)
      .filter((c): c is HTMLElement => c instanceof HTMLElement)
      .map(
        (child) =>
          new Paragraph({
            ...paragraphOptions(style),
            indent: { left: charsToTwip(2, style.fontSizePt), firstLine: 0 },
            border: { left: { style: BorderStyle.SINGLE, size: 18, color: '5B54D6', space: 8 } },
            children: inlineRuns(child, { ...runOptions(style, setup.typography.baseFontFamily), color: '575C6B' }, style.fontSizePt),
          }),
      );
  }

  if (tag === 'PRE') {
    const style = setup.typography.body;
    // 代码块按行拆段：docx 里没有 <pre>，换行必须自己变成段落或 break
    return (el.textContent ?? '').split('\n').map(
      (line) =>
        new Paragraph({
          spacing: { before: 0, after: 0, line: 240, lineRule: LineRuleType.AUTO },
          shading: { type: ShadingType.CLEAR, fill: 'F2F3F7' },
          children: [new TextRun({ text: line || ' ', font: MONO, size: halfPt(style.fontSizePt * 0.9) })],
        }),
    );
  }

  if (tag === 'TABLE') return [buildTable(el, ctx)];

  if (tag === 'HR') {
    return [
      new Paragraph({
        spacing: { before: twip(8), after: twip(8) },
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D8DAE2' } },
        children: [],
      }),
    ];
  }

  if (tag === 'IMG') return [buildImage(el as HTMLImageElement, ctx)];

  // 图片常被包在 <figure> / <div> 里，容器本身不产出段落，继续往下走
  const children = Array.from(el.children).filter((c): c is HTMLElement => c instanceof HTMLElement);
  if (children.length) return children.flatMap((c) => buildBlock(c, ctx, depth));
  if ((el.textContent ?? '').trim()) return [makeParagraph(el, 'P', ctx)];
  return [];
}

/** 把若干块塞进一个临时容器，好让 inlineRuns 一次遍历完（列表项里可能有多个 <p>） */
function wrapAll(blocks: HTMLElement[]): HTMLElement {
  const box = document.createElement('div');
  for (const b of blocks) box.appendChild(b.cloneNode(true));
  return box;
}

/** 正文 HTML → docx 块序列 */
export function htmlToDocxBlocks(bodyHtml: string, ctx: DocxBuildContext): (Paragraph | Table)[] {
  const doc = new DOMParser().parseFromString(`<body>${bodyHtml}</body>`, 'text/html');
  const blocks = Array.from(doc.body.children).filter((c): c is HTMLElement => c instanceof HTMLElement);
  const out = blocks.flatMap((el) => buildBlock(el, ctx));
  // 空文档也得有一个段落，否则 Word 认为文件损坏
  return out.length ? out : [new Paragraph({ children: [] })];
}

/** 收集正文里所有 <img> 的 src，供调用方预先解码 */
export function collectImageSources(bodyHtml: string): string[] {
  const doc = new DOMParser().parseFromString(`<body>${bodyHtml}</body>`, 'text/html');
  return [...new Set(Array.from(doc.querySelectorAll('img')).map((img) => img.getAttribute('src') ?? '').filter(Boolean))];
}

export { convertMillimetersToTwip, halfPt, twip, charsToTwip };
