import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  LevelFormat,
  LevelSuffix,
  LineRuleType,
  PageNumber,
  PageOrientation,
  Packer,
  Paragraph,
  Tab,
  TabStopType,
  TextRun,
  convertMillimetersToTwip,
  type ILevelsOptions,
} from 'docx';

import { docxFont } from '@/features/editor/lib/fonts';
import { collectImageSources, htmlToDocxBlocks, docxColor, type DocxBuildContext } from '@/features/editor/lib/html-to-docx';
import { resolvePage, type HeadingNumbering, type PageSetup } from '@/features/editor/lib/page-setup';
import { hasRunningContent, renderRunningText, type RunningBox, type RunningContext } from '@/features/editor/lib/running-head';

/**
 * 正文 + 页面设置 → .docx。
 *
 * 做这条导出路径的直接原因：**HTML 打印出的 PDF，页眉页脚只能出现在文首和文末**——
 * 浏览器没有「每页重复」的机制（`@page` 的 margin box 至今没有浏览器实现），
 * 而 docx 有真正的 header/footer 部件，Word / WPS 打开就是每页都有，
 * 页码还能用域代码（PAGE / NUMPAGES）给出**真实**值，而不是我们估算的那个。
 *
 * 也就是说：要「所见即所得的分页 + 逐页页眉页脚 + 真页码」，正确答案不是自己写分页引擎，
 * 而是把分页这件事交给本来就会做它的排版程序。
 */

const twip = (pt: number): number => Math.round(pt * 20);

/* ---------------- 页眉 / 页脚 ---------------- */

/** 页码字段：{page} / {pages} 要变成 Word 域，其余文本走普通字段求值 */
const FIELD_SPLIT = /(\{page\}|\{pages\})/g;

function runningSlotChildren(text: string, ctx: RunningContext, style: { size: number; color?: string; font?: ReturnType<typeof docxFont> }) {
  if (!text.trim()) return [];
  return text
    .split(FIELD_SPLIT)
    .filter((part) => part !== '')
    .map((part) => {
      const base = { size: style.size, ...(style.color ? { color: style.color } : {}), ...(style.font ? { font: style.font } : {}) };
      if (part === '{page}') return new TextRun({ ...base, children: [PageNumber.CURRENT] });
      if (part === '{pages}') return new TextRun({ ...base, children: [PageNumber.TOTAL_PAGES] });
      return new TextRun({ ...base, text: renderRunningText(part, ctx) });
    });
}

/**
 * 一条页眉/页脚 → 一个段落。
 *
 * 三格用**制表位**实现，而不是三列表格：这正是 Word 自己的页眉做法——
 * 一个居中制表位在版心正中、一个右对齐制表位在版心右端，文本用 Tab 分隔。
 * 用表格会带上边框、行高和单元格边距，在页眉里怎么调都不像原生的。
 */
function runningParagraph(box: RunningBox, kind: 'header' | 'footer', ctx: RunningContext, contentWidthTwip: number): Paragraph {
  const style = {
    size: Math.round(box.fontSizePt * 2),
    color: box.color ? docxColor(box.color) : '8A8F9C',
    font: undefined,
  };
  const children = [
    ...runningSlotChildren(box.left, ctx, style),
    new TextRun({ children: [new Tab()] }),
    ...runningSlotChildren(box.center, ctx, style),
    new TextRun({ children: [new Tab()] }),
    ...runningSlotChildren(box.right, ctx, style),
  ];
  const line = { style: BorderStyle.SINGLE, size: 4, color: 'E3E5EC', space: 4 };
  return new Paragraph({
    tabStops: [
      { type: TabStopType.CENTER, position: Math.round(contentWidthTwip / 2) },
      { type: TabStopType.RIGHT, position: contentWidthTwip },
    ],
    spacing: { before: 0, after: 0, line: 240, lineRule: LineRuleType.AUTO },
    ...(box.rule ? { border: kind === 'header' ? { bottom: line } : { top: line } } : {}),
    children,
  });
}

/* ---------------- 编号 ---------------- */

/** 标题多级编号：和 buildPageSetupCss 里的 CSS 计数器规则一一对应 */
const HEADING_LEVELS: Record<
  Exclude<HeadingNumbering, 'none'>,
  { format: NonNullable<ILevelsOptions['format']>; text: string }[]
> = {
  decimal: [
    { format: LevelFormat.DECIMAL, text: '%1' },
    { format: LevelFormat.DECIMAL, text: '%1.%2' },
    { format: LevelFormat.DECIMAL, text: '%1.%2.%3' },
  ],
  legal: [
    { format: LevelFormat.DECIMAL, text: '%1.' },
    { format: LevelFormat.DECIMAL, text: '%1.%2' },
    { format: LevelFormat.DECIMAL, text: '%1.%2.%3' },
  ],
  chinese: [
    { format: LevelFormat.CHINESE_COUNTING, text: '第%1章' },
    { format: LevelFormat.CHINESE_COUNTING, text: '%2、' },
    { format: LevelFormat.CHINESE_COUNTING, text: '（%3）' },
  ],
};

const HEADING_REF = 'ed-headings';
const ORDERED_REF = 'ed-ordered';
const BULLET_REF = 'ed-bullet';

function numberingConfig(setup: PageSetup) {
  const indentStep = Math.round(setup.typography.listIndentChars * setup.typography.body.fontSizePt * 20);
  const config: { reference: string; levels: ILevelsOptions[] }[] = [
    {
      reference: ORDERED_REF,
      levels: Array.from({ length: 5 }, (_, i) => ({
        level: i,
        format: LevelFormat.DECIMAL,
        text: `%${i + 1}.`,
        alignment: AlignmentType.START,
        style: { paragraph: { indent: { left: indentStep * (i + 1), hanging: indentStep } } },
      })),
    },
    {
      reference: BULLET_REF,
      levels: Array.from({ length: 5 }, (_, i) => ({
        level: i,
        format: LevelFormat.BULLET,
        text: ['•', '◦', '▪', '•', '◦'][i % 5]!,
        alignment: AlignmentType.START,
        style: { paragraph: { indent: { left: indentStep * (i + 1), hanging: indentStep } } },
      })),
    },
  ];

  if (setup.typography.headingNumbering !== 'none') {
    const levelStyles = [setup.typography.headings.h1, setup.typography.headings.h2, setup.typography.headings.h3];
    config.push({
      reference: HEADING_REF,
      levels: HEADING_LEVELS[setup.typography.headingNumbering].map((lv, i) => {
        // 编号那几个字用的是**编号定义自己**的 run 属性，不会继承标题第一个 run。
        // 不逐级把字号字体抄过来，「第一章」就会以正文字号缩在 22pt 的标题旁边。
        const heading = levelStyles[i] ?? setup.typography.headings.h1;
        const font = docxFont(heading.fontFamily || setup.typography.baseFontFamily);
        return {
          level: i,
          format: lv.format,
          text: lv.text,
          alignment: AlignmentType.START,
          style: {
            // 标题编号不该带悬挂缩进：Word 默认给编号段落加的那套缩进，用在标题上是错的
            paragraph: { indent: { left: 0, firstLine: 0 } },
            run: {
              size: Math.round(heading.fontSizePt * 2),
              bold: heading.bold,
              ...(heading.color ? { color: docxColor(heading.color) } : { color: '1A1D24' }),
              ...(font ? { font } : {}),
            },
          },
          suffix: LevelSuffix.SPACE,
        };
      }),
    });
  }
  return config;
}

/* ---------------- 图片 ---------------- */

/** 把正文里的图片解码成字节 + 原始尺寸；取不到的（跨域外链、失效地址）留给调用方降级成占位文字 */
async function loadImages(bodyHtml: string): Promise<DocxBuildContext['images']> {
  const out: DocxBuildContext['images'] = new Map();
  await Promise.all(
    collectImageSources(bodyHtml).map(async (src) => {
      try {
        const res = await fetch(src);
        if (!res.ok) return;
        const buffer = new Uint8Array(await res.arrayBuffer());
        const bitmap = await createImageBitmap(new Blob([buffer as unknown as BlobPart]));
        out.set(src, { data: buffer, width: bitmap.width, height: bitmap.height });
        bitmap.close();
      } catch {
        /* 单张图取不到不该让整份导出失败——buildImage 会在原位留一行占位说明 */
      }
    }),
  );
  return out;
}

/* ---------------- 组装 ---------------- */

export interface DocxExportOptions {
  context: RunningContext;
}

export async function buildDocxBlob(setup: PageSetup, bodyHtml: string, options: DocxExportOptions): Promise<Blob> {
  const { context } = options;
  const resolved = resolvePage(setup.page);
  const contentWidthTwip = convertMillimetersToTwip(resolved.contentWidthMm);
  const { typography, layout, page } = setup;

  const ctx: DocxBuildContext = {
    setup,
    images: await loadImages(bodyHtml),
    numbering: {
      ...(typography.headingNumbering !== 'none' ? { headings: HEADING_REF } : {}),
      ordered: ORDERED_REF,
      bullet: BULLET_REF,
    },
    contentWidthTwip,
  };

  const baseFont = docxFont(typography.baseFontFamily || typography.body.fontFamily);

  return Packer.toBlob(
    new Document({
      creator: 'Agent Editor',
      title: context.title,
      description: context.project ? `项目：${context.project}` : undefined,
      numbering: { config: numberingConfig(setup) },
      styles: {
        // 文档默认字体/字号：没被段落属性显式覆盖的地方（比如 Word 里新敲的一行）也跟着它
        default: {
          document: {
            run: { size: Math.round(typography.body.fontSizePt * 2), ...(baseFont ? { font: baseFont } : {}) },
            paragraph: { spacing: { line: Math.round(typography.body.lineHeight * 240), lineRule: LineRuleType.AUTO } },
          },
        },
      },
      sections: [
        {
          properties: {
            page: {
              size: {
                // docx 的 size 永远按纵向尺寸给，横向靠 orientation 表达；
                // resolvePage 已经把方向折算进 widthMm/heightMm 了，这里要换回去。
                width: convertMillimetersToTwip(
                  page.orientation === 'landscape' ? resolved.heightMm : resolved.widthMm,
                ),
                height: convertMillimetersToTwip(
                  page.orientation === 'landscape' ? resolved.widthMm : resolved.heightMm,
                ),
                orientation: page.orientation === 'landscape' ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
              },
              margin: {
                top: convertMillimetersToTwip(resolved.margins.top),
                right: convertMillimetersToTwip(resolved.margins.right),
                bottom: convertMillimetersToTwip(resolved.margins.bottom),
                left: convertMillimetersToTwip(resolved.margins.left),
                header: convertMillimetersToTwip(page.headerMm),
                footer: convertMillimetersToTwip(page.footerMm),
                gutter: convertMillimetersToTwip(page.gutterMm),
              },
            },
            ...(layout.columns > 1
              ? { column: { count: layout.columns, space: convertMillimetersToTwip(layout.columnGapMm), separate: layout.columnRule } }
              : {}),
          },
          ...(hasRunningContent(layout.header)
            ? { headers: { default: new Header({ children: [runningParagraph(layout.header, 'header', context, contentWidthTwip)] }) } }
            : {}),
          ...(hasRunningContent(layout.footer)
            ? { footers: { default: new Footer({ children: [runningParagraph(layout.footer, 'footer', context, contentWidthTwip)] }) } }
            : {}),
          children: htmlToDocxBlocks(bodyHtml, ctx),
        },
      ],
    }),
  );
}

export { twip };
