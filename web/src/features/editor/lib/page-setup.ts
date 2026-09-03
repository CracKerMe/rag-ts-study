import { FONT_CATALOG } from '@/features/editor/lib/fonts';
import {
  DEFAULT_FOOTER,
  DEFAULT_HEADER,
  normalizeRunningBox,
  type RunningBox,
} from '@/features/editor/lib/running-head';

/**
 * Word 式「页面设置」的领域模型：纸张 / 页边距 / 版式 / 缩进 / 行文风格 /
 * 正文与各级标题的独立样式，以及把这套配置编译成 CSS 的纯函数。
 *
 * 这里只有数据和纯计算——DOM 注入在 hooks/usePageSetup.ts，界面在 components/PageSetupDialog.tsx。
 * 编译产物同时服务三个场景：编辑器内实时预览、导出 HTML、浏览器打印（@page）。
 */

/* ---------------- 纸张 ---------------- */

export type PaperKey = 'a3' | 'a4' | 'a5' | 'b5' | 'letter' | 'legal' | 'custom';

export interface PaperSpec {
  key: PaperKey;
  label: string;
  /** 纵向时的毫米尺寸；custom 由用户填 */
  width: number;
  height: number;
}

export const PAPERS: PaperSpec[] = [
  { key: 'a4', label: 'A4（21 × 29.7 cm）', width: 210, height: 297 },
  { key: 'a3', label: 'A3（29.7 × 42 cm）', width: 297, height: 420 },
  { key: 'a5', label: 'A5（14.8 × 21 cm）', width: 148, height: 210 },
  { key: 'b5', label: 'B5（18.2 × 25.7 cm）', width: 182, height: 257 },
  { key: 'letter', label: 'Letter（21.59 × 27.94 cm）', width: 215.9, height: 279.4 },
  { key: 'legal', label: 'Legal（21.59 × 35.56 cm）', width: 215.9, height: 355.6 },
  { key: 'custom', label: '自定义', width: 210, height: 297 },
];

export type Orientation = 'portrait' | 'landscape';

export interface PageMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** 对齐 Word「页边距」下拉里的那几套预设（单位 mm，Word 用的是英寸，这里换算过来） */
export const MARGIN_PRESETS: { key: string; label: string; margins: PageMargins; hint: string }[] = [
  { key: 'normal', label: '普通', margins: { top: 25.4, bottom: 25.4, left: 31.8, right: 31.8 }, hint: '上下 2.54 / 左右 3.18 cm' },
  { key: 'narrow', label: '窄', margins: { top: 12.7, bottom: 12.7, left: 12.7, right: 12.7 }, hint: '四边 1.27 cm' },
  { key: 'moderate', label: '适中', margins: { top: 25.4, bottom: 25.4, left: 19.1, right: 19.1 }, hint: '上下 2.54 / 左右 1.91 cm' },
  { key: 'wide', label: '宽', margins: { top: 25.4, bottom: 25.4, left: 50.8, right: 50.8 }, hint: '上下 2.54 / 左右 5.08 cm' },
  { key: 'gov', label: '公文（GB/T 9704）', margins: { top: 37, bottom: 35, left: 28, right: 26 }, hint: '上 3.7 / 下 3.5 / 左 2.8 / 右 2.6 cm' },
];

/** 按 key 取一套预设页边距；找不到就回落到「普通」 */
export function presetMargins(key: string): PageMargins {
  const found = MARGIN_PRESETS.find((p) => p.key === key);
  return found ? { ...found.margins } : { top: 25.4, bottom: 25.4, left: 31.8, right: 31.8 };
}

export interface PageConfig {
  paper: PaperKey;
  /** 自定义纸张尺寸（纵向语义），非 custom 时跟随 PAPERS 同步 */
  widthMm: number;
  heightMm: number;
  orientation: Orientation;
  margins: PageMargins;
  /** 装订线：额外加到内侧（或顶部）的空白 */
  gutterMm: number;
  gutterPosition: 'left' | 'top';
  /** 页眉/页脚距页边界 */
  headerMm: number;
  footerMm: number;
  paperColor: string;
}

/* ---------------- 版式 ---------------- */

export interface LayoutConfig {
  /** 分栏数与栏间距 */
  columns: number;
  columnGapMm: number;
  columnRule: boolean;
  /** 页面视图：把正文画成一张纸（底色 + 投影 + 页边距留白） */
  paperView: boolean;
  /** 页边距参考线 */
  marginGuides: boolean;
  /** 按页高画出的分页参考线 */
  pageBreakGuides: boolean;
  header: RunningBox;
  footer: RunningBox;
}

/* ---------------- 段落样式（正文与各级标题共用的形状） ---------------- */

export interface BlockStyle {
  /** 空串 = 继承文档默认字体 */
  fontFamily: string;
  fontSizePt: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string;
  /** 行距倍数 */
  lineHeight: number;
  /** 字间距，em */
  letterSpacingEm: number;
  align: 'left' | 'center' | 'right' | 'justify';
  /** 段前 / 段后间距，pt */
  spaceBeforePt: number;
  spaceAfterPt: number;
  /** 首行缩进（字符）；负值即悬挂缩进 */
  firstLineIndentChars: number;
  /** 左 / 右整体缩进（字符） */
  indentLeftChars: number;
  indentRightChars: number;
  /** 与下段同页（打印时不在此处断页） */
  keepWithNext: boolean;
  /** 段前分页（打印/导出生效） */
  pageBreakBefore: boolean;
}

export type HeadingLevel = 'h1' | 'h2' | 'h3';

/** 标题多级编号：用 CSS 计数器实现，和 Word 的「多级列表」一个意思 */
export type HeadingNumbering = 'none' | 'decimal' | 'chinese' | 'legal';

export interface TypographyConfig {
  /** 文档默认字体：正文与标题的 fontFamily 留空时回落到它 */
  baseFontFamily: string;
  body: BlockStyle;
  headings: Record<HeadingLevel, BlockStyle>;
  headingNumbering: HeadingNumbering;
  /** 列表缩进（字符） */
  listIndentChars: number;
  /** 列表项间距，pt */
  listItemSpacingPt: number;
  /** 行尾标点悬挂 */
  hangingPunctuation: boolean;
  /** 允许西文单词内断行（中文长串场景） */
  breakAllWords: boolean;
  /** 中文标点换行规则：严格禁则 */
  strictLineBreak: boolean;
}

export interface PageSetup {
  page: PageConfig;
  layout: LayoutConfig;
  typography: TypographyConfig;
}

/* ---------------- 默认值 ---------------- */

/** 排版预设要用到的几个字体族，统一从字体目录取，避免和工具栏各写一份 */
function stackOf(key: string): string {
  return FONT_CATALOG.find((f) => f.key === key)?.stack ?? '';
}

/** 中文字号 ↔ 磅值：填在字号选择框里，比让用户背 12pt=小四 友好得多 */
export const CN_FONT_SIZES: { label: string; pt: number }[] = [
  { label: '初号', pt: 42 },
  { label: '小初', pt: 36 },
  { label: '一号', pt: 26 },
  { label: '小一', pt: 24 },
  { label: '二号', pt: 22 },
  { label: '小二', pt: 18 },
  { label: '三号', pt: 16 },
  { label: '小三', pt: 15 },
  { label: '四号', pt: 14 },
  { label: '小四', pt: 12 },
  { label: '五号', pt: 10.5 },
  { label: '小五', pt: 9 },
  { label: '六号', pt: 7.5 },
];

export function cnSizeLabel(pt: number): string | null {
  return CN_FONT_SIZES.find((s) => Math.abs(s.pt - pt) < 0.01)?.label ?? null;
}

function block(patch: Partial<BlockStyle> = {}): BlockStyle {
  return {
    fontFamily: '',
    fontSizePt: 12,
    bold: false,
    italic: false,
    underline: false,
    color: '',
    lineHeight: 1.75,
    letterSpacingEm: 0,
    align: 'left',
    spaceBeforePt: 0,
    spaceAfterPt: 8,
    firstLineIndentChars: 0,
    indentLeftChars: 0,
    indentRightChars: 0,
    keepWithNext: false,
    pageBreakBefore: false,
    ...patch,
  };
}

export const DEFAULT_PAGE_SETUP: PageSetup = {
  page: {
    paper: 'a4',
    widthMm: 210,
    heightMm: 297,
    orientation: 'portrait',
    margins: presetMargins('normal'),
    gutterMm: 0,
    gutterPosition: 'left',
    headerMm: 12.7,
    footerMm: 12.7,
    paperColor: '',
  },
  layout: {
    columns: 1,
    columnGapMm: 8,
    columnRule: false,
    paperView: false,
    marginGuides: false,
    pageBreakGuides: false,
    header: { ...DEFAULT_HEADER },
    footer: { ...DEFAULT_FOOTER },
  },
  typography: {
    baseFontFamily: '',
    body: block({ fontSizePt: 12, lineHeight: 1.75, spaceAfterPt: 8 }),
    headings: {
      h1: block({ fontSizePt: 22, bold: true, lineHeight: 1.3, spaceBeforePt: 20, spaceAfterPt: 10, keepWithNext: true }),
      h2: block({ fontSizePt: 16, bold: true, lineHeight: 1.35, spaceBeforePt: 16, spaceAfterPt: 8, keepWithNext: true }),
      h3: block({ fontSizePt: 14, bold: true, lineHeight: 1.4, spaceBeforePt: 12, spaceAfterPt: 6, keepWithNext: true }),
    },
    headingNumbering: 'none',
    listIndentChars: 2,
    listItemSpacingPt: 3,
    hangingPunctuation: false,
    breakAllWords: false,
    strictLineBreak: true,
  },
};

/* ---------------- 行文风格预设 ---------------- */

export interface StylePreset {
  key: string;
  label: string;
  hint: string;
  apply: (setup: PageSetup) => PageSetup;
}

const song = stackOf('songti');
const hei = stackOf('heiti');
const fangsong = stackOf('fangsong-gb');
const serifEn = stackOf('times');

/**
 * 「行文风格」= 一次性把字体族 / 字号 / 行距 / 缩进 / 标题层级 / 页边距 全套换掉。
 * 只动排版，不动纸张方向与页眉页脚这些用户可能单独调过的东西。
 */
export const STYLE_PRESETS: StylePreset[] = [
  {
    key: 'screen',
    label: '屏幕阅读',
    hint: '无缩进、段间留白、无衬线；默认风格',
    apply: (s) => ({
      ...s,
      page: { ...s.page, margins: presetMargins('moderate') },
      typography: {
        ...s.typography,
        baseFontFamily: '',
        body: { ...s.typography.body, fontFamily: '', fontSizePt: 12, lineHeight: 1.75, firstLineIndentChars: 0, spaceAfterPt: 8, align: 'left' },
        headings: {
          h1: { ...s.typography.headings.h1, fontFamily: '', fontSizePt: 22, align: 'left', firstLineIndentChars: 0 },
          h2: { ...s.typography.headings.h2, fontFamily: '', fontSizePt: 16, align: 'left', firstLineIndentChars: 0 },
          h3: { ...s.typography.headings.h3, fontFamily: '', fontSizePt: 14, align: 'left', firstLineIndentChars: 0 },
        },
        headingNumbering: 'none',
      },
    }),
  },
  {
    key: 'gov',
    label: '公文（仿宋 + 三号）',
    hint: '正文仿宋三号、首行缩进 2 字符、固定行距、标题居中',
    apply: (s) => ({
      ...s,
      page: { ...s.page, margins: presetMargins('gov') },
      typography: {
        ...s.typography,
        baseFontFamily: fangsong,
        body: { ...s.typography.body, fontFamily: fangsong, fontSizePt: 16, lineHeight: 1.55, firstLineIndentChars: 2, spaceBeforePt: 0, spaceAfterPt: 0, align: 'justify' },
        headings: {
          h1: { ...s.typography.headings.h1, fontFamily: hei, fontSizePt: 22, bold: false, align: 'center', firstLineIndentChars: 0, spaceBeforePt: 0, spaceAfterPt: 18, lineHeight: 1.4 },
          h2: { ...s.typography.headings.h2, fontFamily: hei, fontSizePt: 16, bold: false, align: 'left', firstLineIndentChars: 2, spaceBeforePt: 6, spaceAfterPt: 6 },
          h3: { ...s.typography.headings.h3, fontFamily: fangsong, fontSizePt: 16, bold: true, align: 'left', firstLineIndentChars: 2, spaceBeforePt: 4, spaceAfterPt: 4 },
        },
        headingNumbering: 'chinese',
        hangingPunctuation: true,
      },
    }),
  },
  {
    key: 'paper',
    label: '学术论文',
    hint: '宋体正文、首行缩进、1.5 倍行距、数字多级编号',
    apply: (s) => ({
      ...s,
      page: { ...s.page, margins: presetMargins('normal') },
      typography: {
        ...s.typography,
        baseFontFamily: song,
        body: { ...s.typography.body, fontFamily: song, fontSizePt: 12, lineHeight: 1.5, firstLineIndentChars: 2, spaceBeforePt: 0, spaceAfterPt: 0, align: 'justify' },
        headings: {
          h1: { ...s.typography.headings.h1, fontFamily: hei, fontSizePt: 16, bold: true, align: 'center', firstLineIndentChars: 0, spaceBeforePt: 18, spaceAfterPt: 12 },
          h2: { ...s.typography.headings.h2, fontFamily: hei, fontSizePt: 14, bold: true, align: 'left', firstLineIndentChars: 0, spaceBeforePt: 12, spaceAfterPt: 8 },
          h3: { ...s.typography.headings.h3, fontFamily: hei, fontSizePt: 12, bold: true, align: 'left', firstLineIndentChars: 0, spaceBeforePt: 10, spaceAfterPt: 6 },
        },
        headingNumbering: 'decimal',
      },
    }),
  },
  {
    key: 'report',
    label: '商务报告',
    hint: '无衬线标题 + 衬线正文、段间距分明、法条式编号',
    apply: (s) => ({
      ...s,
      page: { ...s.page, margins: presetMargins('moderate') },
      typography: {
        ...s.typography,
        baseFontFamily: serifEn,
        body: { ...s.typography.body, fontFamily: serifEn, fontSizePt: 11.5, lineHeight: 1.7, firstLineIndentChars: 0, spaceBeforePt: 0, spaceAfterPt: 10, align: 'justify' },
        headings: {
          h1: { ...s.typography.headings.h1, fontFamily: hei, fontSizePt: 20, bold: true, align: 'left', spaceBeforePt: 22, spaceAfterPt: 10 },
          h2: { ...s.typography.headings.h2, fontFamily: hei, fontSizePt: 15, bold: true, align: 'left', spaceBeforePt: 16, spaceAfterPt: 8 },
          h3: { ...s.typography.headings.h3, fontFamily: hei, fontSizePt: 13, bold: true, align: 'left', spaceBeforePt: 12, spaceAfterPt: 6 },
        },
        headingNumbering: 'legal',
      },
    }),
  },
  {
    key: 'book',
    label: '书籍排版',
    hint: '对称页边距、两端对齐、首行缩进、章节另起一页',
    apply: (s) => ({
      ...s,
      page: { ...s.page, paper: 'b5', widthMm: 182, heightMm: 257, gutterMm: 8, margins: { top: 22, bottom: 22, left: 20, right: 20 } },
      typography: {
        ...s.typography,
        baseFontFamily: song,
        body: { ...s.typography.body, fontFamily: song, fontSizePt: 11, lineHeight: 1.8, firstLineIndentChars: 2, spaceBeforePt: 0, spaceAfterPt: 0, align: 'justify' },
        headings: {
          h1: { ...s.typography.headings.h1, fontFamily: song, fontSizePt: 20, bold: true, align: 'center', spaceBeforePt: 24, spaceAfterPt: 18, pageBreakBefore: true },
          h2: { ...s.typography.headings.h2, fontFamily: song, fontSizePt: 15, bold: true, align: 'left', spaceBeforePt: 16, spaceAfterPt: 8 },
          h3: { ...s.typography.headings.h3, fontFamily: song, fontSizePt: 12.5, bold: true, align: 'left', spaceBeforePt: 12, spaceAfterPt: 6 },
        },
        headingNumbering: 'chinese',
        hangingPunctuation: true,
      },
    }),
  },
];

/* ---------------- 派生计算 ---------------- */

export interface ResolvedPage {
  widthMm: number;
  heightMm: number;
  margins: PageMargins;
  /** 版心宽 / 高（毫米） */
  contentWidthMm: number;
  contentHeightMm: number;
}

/** 把方向、装订线折算进去，得到实际的纸张与页边距 */
export function resolvePage(page: PageConfig): ResolvedPage {
  const spec = PAPERS.find((p) => p.key === page.paper);
  const baseW = page.paper === 'custom' || !spec ? page.widthMm : spec.width;
  const baseH = page.paper === 'custom' || !spec ? page.heightMm : spec.height;
  const widthMm = page.orientation === 'landscape' ? baseH : baseW;
  const heightMm = page.orientation === 'landscape' ? baseW : baseH;

  const margins: PageMargins = { ...page.margins };
  if (page.gutterMm > 0) {
    if (page.gutterPosition === 'top') margins.top += page.gutterMm;
    else margins.left += page.gutterMm;
  }

  return {
    widthMm,
    heightMm,
    margins,
    contentWidthMm: Math.max(20, widthMm - margins.left - margins.right),
    contentHeightMm: Math.max(20, heightMm - margins.top - margins.bottom),
  };
}

const MM_PER_PT = 25.4 / 72;

/** 版心一页能放下多少行正文——纯估算，用来在对话框里给个参考数字 */
export function estimateLinesPerPage(setup: PageSetup): number {
  const { contentHeightMm } = resolvePage(setup.page);
  const lineMm = setup.typography.body.fontSizePt * setup.typography.body.lineHeight * MM_PER_PT;
  return Math.max(1, Math.floor(contentHeightMm / lineMm));
}

/* ---------------- CSS 编译 ---------------- */

const num = (n: number): string => String(Math.round(n * 1000) / 1000);
const mm = (n: number): string => `${num(n)}mm`;
const pt = (n: number): string => `${num(n)}pt`;

function fontOf(style: BlockStyle, base: string): string {
  return style.fontFamily || base;
}

/** 一个段落级样式 → CSS 声明列表（不含选择器） */
function blockDecls(style: BlockStyle, base: string): string[] {
  const decls: string[] = [];
  const family = fontOf(style, base);
  if (family) decls.push(`font-family: ${family}`);
  decls.push(`font-size: ${pt(style.fontSizePt)}`);
  decls.push(`font-weight: ${style.bold ? 700 : 400}`);
  decls.push(`font-style: ${style.italic ? 'italic' : 'normal'}`);
  decls.push(`text-decoration-line: ${style.underline ? 'underline' : 'none'}`);
  if (style.color) decls.push(`color: ${style.color}`);
  decls.push(`line-height: ${num(style.lineHeight)}`);
  decls.push(`letter-spacing: ${num(style.letterSpacingEm)}em`);
  decls.push(`text-align: ${style.align}`);
  decls.push(`margin-top: ${pt(style.spaceBeforePt)}`);
  decls.push(`margin-bottom: ${pt(style.spaceAfterPt)}`);

  // 缩进以「字符」为单位，即相对该段自身字号的 em——和 Word 的字符缩进语义一致
  decls.push(`text-indent: ${num(style.firstLineIndentChars)}em`);
  const hanging = Math.max(0, -style.firstLineIndentChars);
  decls.push(`margin-left: ${num(style.indentLeftChars + hanging)}em`);
  decls.push(`margin-right: ${num(style.indentRightChars)}em`);
  if (style.keepWithNext) decls.push('break-after: avoid', 'page-break-after: avoid');
  if (style.pageBreakBefore) decls.push('break-before: page', 'page-break-before: always');
  return decls;
}

const NUMBER_RULES: Record<Exclude<HeadingNumbering, 'none'>, [string, string, string]> = {
  // [h1, h2, h3] 的 content 表达式
  decimal: ['counter(ed-h1) "  "', 'counter(ed-h1) "." counter(ed-h2) "  "', 'counter(ed-h1) "." counter(ed-h2) "." counter(ed-h3) "  "'],
  chinese: ['"第" counter(ed-h1, cjk-ideographic) "章  "', 'counter(ed-h2, cjk-ideographic) "、"', '"（" counter(ed-h3, cjk-ideographic) "）"'],
  legal: ['counter(ed-h1) ". "', 'counter(ed-h1) "." counter(ed-h2) " "', 'counter(ed-h1) "." counter(ed-h2) "." counter(ed-h3) " "'],
};

export interface CssOptions {
  /** 作用域选择器，默认编辑器里的纸张容器 */
  scope?: string;
  /** 正文根节点选择器（编辑器里是 .ProseMirror，导出时是 .ed-doc） */
  root?: string;
  /** 是否输出纸张几何（宽度/内边距/底色）；导出时交给 @page，可关掉 */
  geometry?: boolean;
}

/**
 * 把页面设置编译成一段 CSS。
 * 之所以走「生成 CSS 文本 + 注入 <style>」而不是内联 style：
 * 标题/正文/列表是编辑器动态产出的节点，只有选择器才够得着它们。
 */
export function buildPageSetupCss(setup: PageSetup, options: CssOptions = {}): string {
  const scope = options.scope ?? '.ed-paper';
  const root = options.root ?? '.ProseMirror';
  const geometry = options.geometry !== false;
  const { page, layout, typography } = setup;
  const resolved = resolvePage(page);
  const sel = `${scope} ${root}`;
  const out: string[] = [];

  if (geometry) {
    out.push(
      `${scope} {`,
      `  --ed-page-w: ${mm(resolved.widthMm)};`,
      `  --ed-page-h: ${mm(resolved.heightMm)};`,
      `  --ed-page-mt: ${mm(resolved.margins.top)};`,
      `  --ed-page-mr: ${mm(resolved.margins.right)};`,
      `  --ed-page-mb: ${mm(resolved.margins.bottom)};`,
      `  --ed-page-ml: ${mm(resolved.margins.left)};`,
      `  --ed-page-header: ${mm(page.headerMm)};`,
      `  --ed-page-footer: ${mm(page.footerMm)};`,
      `  --ed-page-content-h: ${mm(resolved.contentHeightMm)};`,
      page.paperColor ? `  --ed-paper-bg: ${page.paperColor};` : '',
      `}`,
    );
  }

  // ---- 正文根 ----
  const bodyDecls = blockDecls(typography.body, typography.baseFontFamily);
  const rootDecls = bodyDecls.filter((d) => !/^(margin|text-indent|break-|font-family)/.test(d));
  // 正文根挂的是「文档默认字体」而不是正文段落字体：没单独设字体的标题继承的是它，
  // 这样「默认字体」这个设置才名副其实——正文自己的字体在下面的 p 规则里单独给。
  const rootFamily = typography.baseFontFamily || typography.body.fontFamily;
  if (rootFamily) rootDecls.push(`font-family: ${rootFamily}`);
  rootDecls.push('max-width: none');
  rootDecls.push('margin: 0');
  if (layout.columns > 1) {
    rootDecls.push(`column-count: ${layout.columns}`);
    rootDecls.push(`column-gap: ${mm(layout.columnGapMm)}`);
    if (layout.columnRule) rootDecls.push('column-rule: 1px solid var(--color-ed-border)');
  }
  if (typography.hangingPunctuation) rootDecls.push('hanging-punctuation: allow-end');
  rootDecls.push(`word-break: ${typography.breakAllWords ? 'break-all' : 'normal'}`);
  rootDecls.push(`line-break: ${typography.strictLineBreak ? 'strict' : 'auto'}`);
  rootDecls.push('text-justify: inter-ideograph');
  out.push(`${sel} { ${rootDecls.join('; ')}; }`);

  // ---- 正文段落（含引用、表格单元格里的段落） ----
  out.push(`${sel} p { ${bodyDecls.join('; ')}; }`);
  // 表格与列表内部不该再吃一遍首行缩进和段间距：
  // 缩进会让单元格里全是空半行，段前间距会把单元格首行顶下去、和相邻单元格错位。
  out.push(
    `${sel} td p, ${sel} th p, ${sel} li p { text-indent: 0; margin-left: 0; margin-right: 0; margin-top: 0; }`,
    `${sel} td p:last-child, ${sel} th p:last-child, ${sel} li p:last-child { margin-bottom: 0; }`,
  );

  // ---- 列表 ----
  out.push(
    `${sel} ul, ${sel} ol { padding-left: ${num(typography.listIndentChars)}em; margin-top: ${pt(typography.body.spaceBeforePt)}; margin-bottom: ${pt(typography.body.spaceAfterPt)}; margin-left: ${num(typography.body.indentLeftChars)}em; text-indent: 0; }`,
    `${sel} li { margin-top: ${pt(typography.listItemSpacingPt)}; margin-bottom: ${pt(typography.listItemSpacingPt)}; text-indent: 0; }`,
  );

  // ---- 各级标题 ----
  (['h1', 'h2', 'h3'] as HeadingLevel[]).forEach((level) => {
    const style = typography.headings[level];
    out.push(`${sel} ${level} { ${blockDecls(style, typography.baseFontFamily).join('; ')}; }`);
  });

  // ---- 标题多级编号 ----
  if (typography.headingNumbering !== 'none') {
    const [c1, c2, c3] = NUMBER_RULES[typography.headingNumbering];
    out.push(
      `${sel} { counter-reset: ed-h1 ed-h2 ed-h3; }`,
      `${sel} h1 { counter-increment: ed-h1; counter-reset: ed-h2 ed-h3; }`,
      `${sel} h2 { counter-increment: ed-h2; counter-reset: ed-h3; }`,
      `${sel} h3 { counter-increment: ed-h3; }`,
      `${sel} h1::before { content: ${c1}; }`,
      `${sel} h2::before { content: ${c2}; }`,
      `${sel} h3::before { content: ${c3}; }`,
    );
  }

  // ---- 页眉 / 页脚 ----
  out.push(...runningDecls(scope, layout.header, 'header'), ...runningDecls(scope, layout.footer, 'footer'));

  // 「距边界」：Word 的语义是距纸张边界，而页眉/页脚在 DOM 里是版心头尾的兄弟节点，
  // 天然落在页边距线上；差值取负就把它顶进页边距里，正好还原 Word 的位置。
  // :not([data-paper-view="off"]) —— 关掉页面视图时没有 padding 可供顶入，
  // 负外边距只会把页眉拽到容器外面；导出的 .ed-doc 不带这个属性，规则照常生效。
  if (geometry) {
    const box = `${scope}:not([data-paper-view="off"]) >`;
    out.push(
      `${box} .ed-run-header { margin-top: calc(${mm(page.headerMm)} - ${mm(resolved.margins.top)}); }`,
      `${box} .ed-run-footer { margin-bottom: calc(${mm(page.footerMm)} - ${mm(resolved.margins.bottom)}); }`,
    );
  }

  return out.filter(Boolean).join('\n');
}

/**
 * 一条页眉/页脚的样式：三格网格 + 自定义字号颜色 + 分隔线。
 *
 * 三格用 `1fr 1fr 1fr` 而不是 flex——等分之后中间那格的居中就是**页面的居中**，
 * 不会因为左右两格字数不同而被推歪，这正是 Word 页眉的行为。
 */
function runningDecls(scope: string, box: RunningBox, kind: 'header' | 'footer'): string[] {
  const sel = `${scope} > .ed-run-${kind}`;
  const decls = [
    'display: grid',
    'grid-template-columns: 1fr 1fr 1fr',
    'align-items: baseline',
    'gap: 0 12px',
    `font-size: ${pt(box.fontSizePt)}`,
    'line-height: 1.5',
  ];
  if (box.color) decls.push(`color: ${box.color}`);
  const line = kind === 'header' ? 'border-bottom' : 'border-top';
  const pad = kind === 'header' ? 'padding-bottom' : 'padding-top';
  decls.push(box.rule ? `${line}: 1px solid var(--ed-run-line, currentColor)` : `${line}: 0`);
  decls.push(`${pad}: ${box.rule ? '6px' : '0'}`);
  return [
    `${sel} { ${decls.join('; ')}; }`,
    `${sel} > .ed-run-left { text-align: left; }`,
    `${sel} > .ed-run-center { text-align: center; }`,
    `${sel} > .ed-run-right { text-align: right; }`,
  ];
}

/** 打印 / 导出用的 @page 规则：真正决定纸张尺寸和页边距的是它 */
export function buildPrintCss(setup: PageSetup): string {
  const r = resolvePage(setup.page);
  const m = r.margins;
  return `@page { size: ${mm(r.widthMm)} ${mm(r.heightMm)}; margin: ${mm(m.top)} ${mm(m.right)} ${mm(m.bottom)} ${mm(m.left)}; }`;
}

/* ---------------- 序列化 ---------------- */

/** 反序列化：容忍缺字段和旧版本数据，任何一层缺了都回落到默认值 */
export function normalizePageSetup(raw: unknown): PageSetup {
  const d = DEFAULT_PAGE_SETUP;
  if (!raw || typeof raw !== 'object') return structuredClone(d);
  const input = raw as Partial<PageSetup>;
  const page = { ...d.page, ...(input.page ?? {}) };
  page.margins = { ...d.page.margins, ...(input.page?.margins ?? {}) };
  const layout = { ...d.layout, ...(input.layout ?? {}) };
  // 页眉页脚自己做迁移：旧版是「一段文字 + 对齐方式」，要落到新的三格结构里
  layout.header = normalizeRunningBox(input.layout?.header, d.layout.header);
  layout.footer = normalizeRunningBox(input.layout?.footer, d.layout.footer);
  const typography = { ...d.typography, ...(input.typography ?? {}) };
  typography.body = { ...d.typography.body, ...(input.typography?.body ?? {}) };
  typography.headings = {
    h1: { ...d.typography.headings.h1, ...(input.typography?.headings?.h1 ?? {}) },
    h2: { ...d.typography.headings.h2, ...(input.typography?.headings?.h2 ?? {}) },
    h3: { ...d.typography.headings.h3, ...(input.typography?.headings?.h3 ?? {}) },
  };
  return { page, layout, typography };
}
