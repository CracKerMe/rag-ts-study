/**
 * 结构还原：把「没有 Markdown 标题」的纯文本（pdftotext / txt）与 docx 的保真 HTML
 * 统一还原成带 `#` 标题的 Markdown，供 chunker 提取 heading 元数据。
 *
 * 背景：chunkMarkdown 只认 ATX 标题（`#`），而 PDF/DOCX 抽出来的纯文本里没有 `#`，
 * 导致入库后 metadata 恒为 {"heading":""}。
 */

/** 标题行最长字符数：超过这个长度基本就是正文了 */
const MAX_HEADING_LEN = 60;

/** 结尾出现这些标点说明是句子而非标题 */
const SENTENCE_TAIL = /[。！？；，,;:：.!?]$/;

/** 正文里引用的 Markdown / LaTeX 片段（论文附录常贴模型原始输出），编号规则对它们误判率高 */
const MARKUP_NOISE = /\*\*|\$|`|\\[a-z]+\{/;

/** `1 概述` / `2.3. FalconDispatcher（分发器）`：编号层级即标题层级 */
const NUMBERED = /^(\d{1,2}(?:\.\d{1,2}){0,4})[.、]?\s+(\S.*)$/;

/** `第三章 调度模型` / `第 2 节 配置` */
const CN_CHAPTER = /^第\s*[一二三四五六七八九十百零〇\d]+\s*([章节篇部])\s*[、.:：]?\s*(.*)$/;

/** 中文公文序号体系：`一、` > `（一）` > `1、` > `（1）`，层级固定，与技术文档的 `1.1` 体系互不干扰 */
const CN_NUMBERING: Array<[RegExp, number]> = [
  [/^[一二三四五六七八九十]{1,3}[、.]\s*\S/, 1],
  [/^[（(][一二三四五六七八九十]{1,3}[）)]\s*\S/, 2],
  [/^\d{1,2}、\s*\S/, 3],
  [/^[（(]\d{1,2}[）)]\s*\S/, 4],
];

/** 中文公文序号 -> 层级；不匹配返回 0 */
function cnNumberingLevel(text: string): number {
  for (const [re, level] of CN_NUMBERING) {
    if (re.test(text)) return level;
  }
  return 0;
}

/** 论文/报告里常见的无编号一级标题 */
const WELL_KNOWN =
  /^(abstract|introduction|related\s+work|background|preliminaries|method(s|ology)?|approach|experiments?|evaluation|results?|analysis|discussion|limitations?|conclusions?|future\s+work|references|bibliography|acknowledge?ments?|appendix(\s+[a-z0-9]+)?|摘要|引言|前言|背景|相关工作|方法|实验|结果|分析|讨论|结论|参考文献|致谢|附录)$/i;

/** 章节编号的首段上限：超过就不是章节号，而是表格里的数值 / 年份 */
const MAX_SECTION_NO = 30;

/** 判断某一行是不是标题，返回层级；不是标题返回 0。baseIndent 为正文主体的缩进基准 */
function headingLevel(line: string, prevBlank: boolean, baseIndent: number): number {
  const text = line.trim();
  if (!text || text.length > MAX_HEADING_LEN || MARKUP_NOISE.test(text)) return 0;

  // 比正文缩进更深的行基本是 pdftotext -layout 的表格/代码，编号规则对它们误判率很高，直接排除。
  // 注意不能简单用「行首有空格」判断：整页带留白的 PDF 里，正文和标题都是缩进的
  const indented = indentOf(line) > baseIndent;
  const numbered = indented ? null : NUMBERED.exec(text);
  if (numbered && !SENTENCE_TAIL.test(text)) {
    const parts = numbered[1].split('.');
    // `1.` -> 1 级，`2.3` -> 2 级，最深 6 级
    if (Number(parts[0]) <= MAX_SECTION_NO) return Math.min(parts.length, 6);
  }

  if (CN_CHAPTER.test(text)) return /章|篇/.test(text) ? 1 : 2;

  const cn = cnNumberingLevel(text);
  // 括号序号（`（一）`/`（1）`）在公文正文里也用作条款开头，长度放宽会把折行的正文条款吞成标题
  if (cn > 0 && !SENTENCE_TAIL.test(text) && (cn < 2 || text.length <= 30)) return cn;

  // 无编号标题误判代价高，额外要求它独占一段（前一行为空行）
  if (prevBlank && WELL_KNOWN.test(text)) return 1;

  return 0;
}

/**
 * 纯文本 -> 带 `#` 标题的 Markdown。
 * 仅在行首插入 `#`，不改动其余内容；分页符 \f 原样保留（chunker 靠它统计页码）。
 */
export function plainTextToMarkdown(text: string): string {
  // 缩进基准逐页计算：arXiv 这类 PDF 首页有侧边栏，整页正文被推到第 40 列开外，
  // 用全文众数会把首页的标题全部误判成「缩进块」
  return text
    .split('\f')
    .map(markPageHeadings)
    .join('\f');
}

function markPageHeadings(page: string): string {
  const lines = page.split(/\r?\n/);
  const baseIndent = modalIndent(lines);
  const out: string[] = [];
  let prevBlank = true;

  for (const line of lines) {
    const level = headingLevel(line, prevBlank, baseIndent);
    // 标题里的连续空白（pdftotext 用空格对齐编号与标题）压成单个空格
    out.push(level > 0 ? `${'#'.repeat(level)} ${line.trim().replace(/\s+/g, ' ')}` : line);
    prevBlank = line.trim().length === 0;
  }
  return out.join('\n');
}

function indentOf(line: string): number {
  return /^\s*/.exec(line)?.[0].length ?? 0;
}

/**
 * 正文主体的缩进基准 = 非空行缩进的众数。
 * pdftotext -layout 会保留整页留白，正文可能整体缩进几十个空格，
 * 只有比这个基准更深的行才算「真缩进」（表格、代码、引用块）。
 */
function modalIndent(lines: string[]): number {
  const counts = new Map<number, number>();
  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = indentOf(line);
    counts.set(indent, (counts.get(indent) ?? 0) + 1);
  }
  let best = 0;
  let bestCount = 0;
  for (const [indent, count] of counts) {
    if (count > bestCount) {
      best = indent;
      bestCount = count;
    }
  }
  return best;
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

function decodeEntities(s: string): string {
  return s
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (m) => ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
}

/**
 * docx 的保真 HTML -> Markdown。
 * mammoth 会把 Word 的「标题 1/2/3」样式映射成 h1~h6，这是 docx 里唯一可靠的结构信息，
 * 比对纯文本做启发式判断准确得多，所以 docx 走这条路径而不是 plainTextToMarkdown。
 */
export function htmlToMarkdown(html: string): string {
  let s = html;
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => {
    const title = stripTags(inner).trim();
    return title ? `\n\n${'#'.repeat(Number(level))} ${title}\n\n` : '\n\n';
  });
  s = boldParagraphsToHeadings(s);
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner: string) => `\n- ${stripTags(inner).trim()}`);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|tr|ul|ol|table|blockquote)>/gi, '\n\n');
  s = s.replace(/<\/t[dh]>/gi, '\t');
  s = stripTags(s);
  s = decodeEntities(s);
  return s
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, '');
}

/** 段落里除加粗外只剩序号/标点，说明这段整体是个手工标题 */
const ONLY_NUMBERING = /^[（(]?[一二三四五六七八九十\d]{0,3}[）)、.．]?$/;

/**
 * 很多 Word 文档不用「标题」样式，而是把标题写成「独占一段的加粗短句」（常带 `一、`、`（一）`、
 * `1、` 这类公文序号）。mammoth 只会把它们转成 <p><strong>…</strong></p>，结构信息就丢了，
 * 这里按「整段基本都是加粗 + 长度短」把它们还原成 h1~h6。
 */
function boldParagraphsToHeadings(html: string): string {
  return html.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (whole, inner: string) => {
    // 含换行的段落是多行内容，不当标题
    if (/<br\s*\/?>/i.test(inner)) return whole;

    const bold = [...inner.matchAll(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => stripTags(m[2]).trim());
    if (bold.length === 0 || bold.every((b) => !b)) return whole;

    const text = decodeEntities(stripTags(inner)).replace(/\s+/g, ' ').trim();
    if (!text || text.length > MAX_HEADING_LEN) return whole;

    // 加粗之外剩下的裸文本：只允许是序号（`（一）` 这种编号常写在加粗之外）
    const residue = decodeEntities(stripTags(inner.replace(/<(strong|b)[^>]*>[\s\S]*?<\/\1>/gi, ''))).trim();
    if (residue && !ONLY_NUMBERING.test(residue)) return whole;

    // 公文序号决定层级；没有序号的加粗短句统一当二级标题
    const level = cnNumberingLevel(text) || (NUMBERED.test(text) ? 3 : 2);
    return `\n\n${'#'.repeat(level)} ${text}\n\n`;
  });
}
