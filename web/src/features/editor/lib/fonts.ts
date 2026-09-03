/**
 * 编辑器与页面设置共用的字体目录。
 *
 * 一个字体在这里由三部分描述：给人看的名字、用于探测「本机是否装了它」的族名候选，
 * 以及真正写进 CSS 的完整回退栈。中文字体在 macOS / Windows 上族名往往不同
 * （宋体 = Songti SC / SimSun），所以 probe 与 stack 都要把两边的写法都列上，
 * 否则换台机器打开就会静默掉回默认字体——这正是导出后「字体没生效」的常见原因。
 */

export type FontCategory = 'cjk-sans' | 'cjk-serif' | 'cjk-kai' | 'cjk-art' | 'latin-sans' | 'latin-serif' | 'mono';

export interface FontDef {
  key: string;
  label: string;
  /** 探测用的族名候选：任意一个装了就算可用 */
  probe: string[];
  /** 写进 CSS 的完整回退栈 */
  stack: string;
  category: FontCategory;
}

export const FONT_CATEGORY_LABEL: Record<FontCategory, string> = {
  'cjk-sans': '中文 · 黑体',
  'cjk-serif': '中文 · 宋体',
  'cjk-kai': '中文 · 楷体 / 仿宋',
  'cjk-art': '中文 · 美术字',
  'latin-sans': '西文 · 无衬线',
  'latin-serif': '西文 · 衬线',
  mono: '等宽',
};

const CJK_SANS_FALLBACK = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif';
const CJK_SERIF_FALLBACK = '"Songti SC", "SimSun", "Noto Serif SC", serif';

export const FONT_CATALOG: FontDef[] = [
  // 中文黑体
  { key: 'pingfang', label: '苹方', probe: ['PingFang SC'], stack: `"PingFang SC", ${CJK_SANS_FALLBACK}`, category: 'cjk-sans' },
  { key: 'yahei', label: '微软雅黑', probe: ['Microsoft YaHei', '微软雅黑'], stack: `"Microsoft YaHei", "微软雅黑", ${CJK_SANS_FALLBACK}`, category: 'cjk-sans' },
  { key: 'heiti', label: '黑体', probe: ['Heiti SC', 'SimHei', '黑体'], stack: `"Heiti SC", "SimHei", "黑体", ${CJK_SANS_FALLBACK}`, category: 'cjk-sans' },
  { key: 'noto-sans-sc', label: '思源黑体', probe: ['Noto Sans SC', 'Source Han Sans SC', 'Source Han Sans CN'], stack: `"Noto Sans SC", "Source Han Sans SC", "Source Han Sans CN", ${CJK_SANS_FALLBACK}`, category: 'cjk-sans' },
  { key: 'hiragino', label: '冬青黑体', probe: ['Hiragino Sans GB'], stack: `"Hiragino Sans GB", ${CJK_SANS_FALLBACK}`, category: 'cjk-sans' },
  { key: 'stheiti', label: '华文黑体', probe: ['STHeiti', 'STHeiti Light'], stack: `"STHeiti", ${CJK_SANS_FALLBACK}`, category: 'cjk-sans' },

  // 中文宋体
  { key: 'songti', label: '宋体', probe: ['Songti SC', 'SimSun', '宋体'], stack: `"Songti SC", "SimSun", "宋体", ${CJK_SERIF_FALLBACK}`, category: 'cjk-serif' },
  { key: 'noto-serif-sc', label: '思源宋体', probe: ['Noto Serif SC', 'Source Han Serif SC', 'Source Han Serif CN'], stack: `"Noto Serif SC", "Source Han Serif SC", "Source Han Serif CN", ${CJK_SERIF_FALLBACK}`, category: 'cjk-serif' },
  { key: 'stsong', label: '华文宋体', probe: ['STSong', '华文宋体'], stack: `"STSong", "华文宋体", ${CJK_SERIF_FALLBACK}`, category: 'cjk-serif' },
  { key: 'stzhongsong', label: '华文中宋', probe: ['STZhongsong', '华文中宋'], stack: `"STZhongsong", "华文中宋", ${CJK_SERIF_FALLBACK}`, category: 'cjk-serif' },
  { key: 'simsun-nsimsun', label: '新宋体', probe: ['NSimSun', '新宋体'], stack: `"NSimSun", "新宋体", ${CJK_SERIF_FALLBACK}`, category: 'cjk-serif' },

  // 中文楷体 / 仿宋
  { key: 'kaiti', label: '楷体', probe: ['Kaiti SC', 'STKaiti', 'KaiTi', '楷体'], stack: `"Kaiti SC", "STKaiti", "KaiTi", "楷体", ${CJK_SERIF_FALLBACK}`, category: 'cjk-kai' },
  { key: 'kaiti-gb', label: '楷体_GB2312', probe: ['KaiTi_GB2312', '楷体_GB2312'], stack: `"KaiTi_GB2312", "楷体_GB2312", "STKaiti", ${CJK_SERIF_FALLBACK}`, category: 'cjk-kai' },
  { key: 'fangsong', label: '仿宋', probe: ['FangSong', 'STFangsong', '仿宋'], stack: `"FangSong", "STFangsong", "仿宋", ${CJK_SERIF_FALLBACK}`, category: 'cjk-kai' },
  { key: 'fangsong-gb', label: '仿宋_GB2312（公文）', probe: ['FangSong_GB2312', '仿宋_GB2312'], stack: `"FangSong_GB2312", "仿宋_GB2312", "STFangsong", "FangSong", ${CJK_SERIF_FALLBACK}`, category: 'cjk-kai' },

  // 中文美术字
  { key: 'xingkai', label: '华文行楷', probe: ['STXingkai', '华文行楷'], stack: `"STXingkai", "华文行楷", ${CJK_SERIF_FALLBACK}`, category: 'cjk-art' },
  { key: 'liti', label: '华文隶书', probe: ['STLiti', '华文隶书', 'LiSu', '隶书'], stack: `"STLiti", "华文隶书", "LiSu", "隶书", ${CJK_SERIF_FALLBACK}`, category: 'cjk-art' },
  { key: 'yuanti', label: '圆体', probe: ['Yuanti SC', 'STYuanti', 'YouYuan', '幼圆'], stack: `"Yuanti SC", "STYuanti", "YouYuan", "幼圆", ${CJK_SANS_FALLBACK}`, category: 'cjk-art' },
  { key: 'weibei', label: '魏碑', probe: ['Weibei SC', 'STWeibei'], stack: `"Weibei SC", "STWeibei", ${CJK_SERIF_FALLBACK}`, category: 'cjk-art' },

  // 西文无衬线
  { key: 'system-ui', label: '系统界面字体', probe: [], stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", ${CJK_SANS_FALLBACK}`, category: 'latin-sans' },
  { key: 'helvetica', label: 'Helvetica / Arial', probe: ['Helvetica Neue', 'Helvetica', 'Arial'], stack: `"Helvetica Neue", Helvetica, Arial, ${CJK_SANS_FALLBACK}`, category: 'latin-sans' },
  { key: 'segoe', label: 'Segoe UI', probe: ['Segoe UI'], stack: `"Segoe UI", ${CJK_SANS_FALLBACK}`, category: 'latin-sans' },
  { key: 'verdana', label: 'Verdana', probe: ['Verdana'], stack: `Verdana, ${CJK_SANS_FALLBACK}`, category: 'latin-sans' },
  { key: 'tahoma', label: 'Tahoma', probe: ['Tahoma'], stack: `Tahoma, ${CJK_SANS_FALLBACK}`, category: 'latin-sans' },
  { key: 'trebuchet', label: 'Trebuchet MS', probe: ['Trebuchet MS'], stack: `"Trebuchet MS", ${CJK_SANS_FALLBACK}`, category: 'latin-sans' },

  // 西文衬线
  { key: 'times', label: 'Times New Roman', probe: ['Times New Roman'], stack: `"Times New Roman", Times, ${CJK_SERIF_FALLBACK}`, category: 'latin-serif' },
  { key: 'georgia', label: 'Georgia', probe: ['Georgia'], stack: `Georgia, ${CJK_SERIF_FALLBACK}`, category: 'latin-serif' },
  { key: 'garamond', label: 'Garamond', probe: ['Garamond', 'EB Garamond', 'Adobe Garamond Pro'], stack: `Garamond, "EB Garamond", ${CJK_SERIF_FALLBACK}`, category: 'latin-serif' },
  { key: 'palatino', label: 'Palatino', probe: ['Palatino', 'Palatino Linotype', 'Book Antiqua'], stack: `Palatino, "Palatino Linotype", "Book Antiqua", ${CJK_SERIF_FALLBACK}`, category: 'latin-serif' },
  { key: 'cambria', label: 'Cambria', probe: ['Cambria'], stack: `Cambria, ${CJK_SERIF_FALLBACK}`, category: 'latin-serif' },

  // 等宽
  { key: 'sf-mono', label: 'SF Mono / Menlo', probe: ['SF Mono', 'Menlo'], stack: `"SF Mono", Menlo, ui-monospace, monospace`, category: 'mono' },
  { key: 'jetbrains', label: 'JetBrains Mono', probe: ['JetBrains Mono'], stack: `"JetBrains Mono", ui-monospace, monospace`, category: 'mono' },
  { key: 'consolas', label: 'Consolas', probe: ['Consolas'], stack: `Consolas, ui-monospace, monospace`, category: 'mono' },
  { key: 'courier', label: 'Courier New', probe: ['Courier New'], stack: `"Courier New", Courier, monospace`, category: 'mono' },
];

export const FONT_CATEGORIES: FontCategory[] = ['cjk-sans', 'cjk-serif', 'cjk-kai', 'cjk-art', 'latin-sans', 'latin-serif', 'mono'];

export function fontByStack(stack: string | null | undefined): FontDef | undefined {
  if (!stack) return undefined;
  return FONT_CATALOG.find((f) => f.stack === stack);
}

/** 把用户手填的字体名包成一个安全的回退栈：带空格/中文的族名要加引号，末尾补通用回退 */
export function customFontStack(name: string): string {
  const clean = name.trim().replace(/^["']|["']$/g, '');
  if (!clean) return '';
  const quoted = /^[A-Za-z][A-Za-z0-9-]*$/.test(clean) ? clean : `"${clean}"`;
  return `${quoted}, ${CJK_SANS_FALLBACK}`;
}

/** 展示用：从回退栈里取出第一个族名（去引号） */
export function primaryFamily(stack: string): string {
  const first = stack.split(',')[0]?.trim() ?? '';
  return first.replace(/^["']|["']$/g, '');
}

/** 已知字体给标签，未知（手填/导入）的就显示它自己的首族名 */
export function fontLabel(stack: string | null | undefined): string {
  if (!stack) return '默认字体';
  return fontByStack(stack)?.label ?? primaryFamily(stack);
}

/* ---------------- 本机可用性探测 ---------------- */

const PROBE_TEXT = '中文汉字AaBbGg0168';
const GENERIC_BASES = ['monospace', 'serif', 'sans-serif'] as const;
const availabilityCache = new Map<string, boolean>();
let probeCtx: CanvasRenderingContext2D | null | undefined;

function ctx(): CanvasRenderingContext2D | null {
  if (probeCtx !== undefined) return probeCtx;
  try {
    probeCtx = document.createElement('canvas').getContext('2d');
  } catch {
    probeCtx = null;
  }
  return probeCtx;
}

/**
 * 判断本机是否装了某个字体：拿它和三种通用族分别排版同一段探针文本，
 * 只要有一次宽度和「纯通用族」不同，就说明浏览器真的用上了这个字体。
 * 这是没有权限门槛的经典做法；queryLocalFonts 那条路要用户额外授权，不适合默认拿来判断。
 */
export function isFontInstalled(family: string): boolean {
  const cached = availabilityCache.get(family);
  if (cached !== undefined) return cached;
  const c = ctx();
  if (!c) return true; // 探测不了就别报警，避免整列表挂满「未安装」
  const hit = GENERIC_BASES.some((base) => {
    c.font = `72px ${base}`;
    const baseline = c.measureText(PROBE_TEXT).width;
    c.font = `72px "${family}", ${base}`;
    return Math.abs(c.measureText(PROBE_TEXT).width - baseline) > 0.5;
  });
  availabilityCache.set(family, hit);
  return hit;
}

/** 一个字体定义在本机是否可用：probe 为空（系统族）视为始终可用 */
export function isFontAvailable(def: FontDef): boolean {
  if (def.probe.length === 0) return true;
  return def.probe.some(isFontInstalled);
}

/** 任意回退栈在本机是否至少有一个具名字体可用（通用族不算） */
export function isStackAvailable(stack: string): boolean {
  const named = stack
    .split(',')
    .map((s) => s.trim().replace(/^["']|["']$/g, ''))
    .filter((s) => s && !/^(serif|sans-serif|monospace|ui-monospace|cursive|fantasy|system-ui|-apple-system|BlinkMacSystemFont)$/.test(s));
  if (named.length === 0) return true;
  return named.some(isFontInstalled);
}

/**
 * 回退栈 → Word 里的字体名。
 *
 * CSS 靠回退栈解决「这台机器上叫什么」，Word 的段落属性只认一个具体名字，
 * 而且西文与中文分两个槽（ascii / eastAsia）——同一个「宋体」在 macOS 上叫
 * Songti SC、在 Windows 上叫 SimSun，只写一个，另一边打开就静默掉回默认字体。
 * 所以这里从字体目录里取 probe 列表：第一个给 ascii，最后一个（通常正是中文名
 * 或 Windows 名）给 eastAsia，两边 Word 都能认出来。
 */
export function docxFont(stack: string): { ascii: string; eastAsia: string } | undefined {
  const value = stack.trim();
  if (!value) return undefined;
  const def = FONT_CATALOG.find((f) => f.stack === value);
  const names = def?.probe.length
    ? def.probe
    : value
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter((s) => s && !/^(serif|sans-serif|monospace|ui-monospace|cursive|fantasy|system-ui|-apple-system|BlinkMacSystemFont)$/.test(s));
  if (names.length === 0) return undefined;
  return { ascii: names[0]!, eastAsia: names[names.length - 1]! };
}
