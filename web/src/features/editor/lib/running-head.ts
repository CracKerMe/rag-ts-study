/**
 * 页眉 / 页脚（running head / running foot）的领域模型。
 *
 * 对齐 Word 的结构：一个页眉不是「一段文字 + 一个对齐方式」，而是**左中右三格**，
 * 每格各写各的——「项目名 … 文档名 … 日期」这种最常见的排法，单文本 + 对齐是排不出来的。
 * 三格之外再给一层字段变量：写 {title} 而不是手抄文档名，改名之后页眉自己跟着变。
 *
 * 这里只有数据与纯函数，不碰 DOM；求值所需的上下文由调用方（编辑器 / 导出）提供。
 */

export interface RunningBox {
  enabled: boolean;
  /** 左 / 中 / 右三格，各自独立；留空的格子不占位 */
  left: string;
  center: string;
  right: string;
  /** 字号，pt */
  fontSizePt: number;
  /** 留空则跟随「弱化文字」的主题色 */
  color: string;
  /** 与正文之间的那条分隔线 */
  rule: boolean;
}

export const DEFAULT_HEADER: RunningBox = {
  enabled: false,
  left: '',
  center: '',
  right: '',
  fontSizePt: 9,
  color: '',
  rule: true,
};

export const DEFAULT_FOOTER: RunningBox = { ...DEFAULT_HEADER };

export type RunningSlot = 'left' | 'center' | 'right';

export const RUNNING_SLOTS: { key: RunningSlot; label: string }[] = [
  { key: 'left', label: '左' },
  { key: 'center', label: '中' },
  { key: 'right', label: '右' },
];

/** 页眉页脚里可用的字段变量，供求值与「插入字段」菜单共用 */
export interface RunningField {
  token: string;
  label: string;
  hint: string;
}

export const RUNNING_FIELDS: RunningField[] = [
  { token: '{title}', label: '文档名', hint: '当前打开的文档名，改名后自动跟随' },
  { token: '{project}', label: '项目名', hint: '当前项目的名称' },
  { token: '{date}', label: '日期', hint: '打开 / 导出时的日期，如 2026-09-03' },
  { token: '{time}', label: '时间', hint: '打开 / 导出时的时刻，如 16:46' },
  { token: '{pages}', label: '总页数', hint: '按版心高度估算的总页数' },
  { token: '{page}', label: '页码', hint: '当前页码；连续视图与导出 HTML 里恒为 1（见下方说明）' },
];

export interface RunningContext {
  /** 文档名 */
  title: string;
  /** 项目名 */
  project: string;
  /** 当前页码：没有分页引擎时恒为 1 */
  page: number;
  /** 总页数（估算） */
  pages: number;
  /** 求值时刻，便于测试注入 */
  now?: Date;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * 把一格文字里的字段变量替换成实际值。
 *
 * 返回的是**纯文本**——转义交给调用方，因为编辑器走 React（自动转义）、
 * 导出走字符串拼接（需要显式 escapeHtml），在这里转会让前者双重转义。
 */
export function renderRunningText(text: string, ctx: RunningContext): string {
  const now = ctx.now ?? new Date();
  const values: Record<string, string> = {
    title: ctx.title,
    project: ctx.project,
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    page: String(ctx.page),
    pages: String(ctx.pages),
  };
  // 未知字段原样留着：用户可能就是想在页眉里写一对花括号，悄悄吞掉比留着更让人困惑
  return text.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
}

/** 三格都空（或没启用）时整条页眉不该占位，否则版心顶部凭空少一行 */
export function hasRunningContent(box: RunningBox): boolean {
  return box.enabled && [box.left, box.center, box.right].some((s) => s.trim().length > 0);
}

/** 旧版页眉页脚的形状：单一文本 + 对齐方式 */
interface LegacyRunningBox {
  enabled?: boolean;
  text?: string;
  align?: RunningSlot;
}

/**
 * 反序列化并迁移旧数据。
 * 旧的 { text, align } 按 align 落到对应的格子里——用户当初填的文字不该因为升级而消失。
 */
export function normalizeRunningBox(raw: unknown, fallback: RunningBox): RunningBox {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const input = raw as Partial<RunningBox> & LegacyRunningBox;
  const box: RunningBox = {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : fallback.enabled,
    left: typeof input.left === 'string' ? input.left : fallback.left,
    center: typeof input.center === 'string' ? input.center : fallback.center,
    right: typeof input.right === 'string' ? input.right : fallback.right,
    fontSizePt: typeof input.fontSizePt === 'number' ? input.fontSizePt : fallback.fontSizePt,
    color: typeof input.color === 'string' ? input.color : fallback.color,
    rule: typeof input.rule === 'boolean' ? input.rule : fallback.rule,
  };
  const legacy = typeof input.text === 'string' ? input.text : '';
  if (legacy && !box.left && !box.center && !box.right) {
    box[input.align === 'left' || input.align === 'right' ? input.align : 'center'] = legacy;
  }
  return box;
}
