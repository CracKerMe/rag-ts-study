/**
 * DOM 工具函数。
 *
 * @deprecated `$`, `$$`, `el` 函数使用了原生 DOM API，在 React 组件中应优先使用
 * React 的 ref + JSX 替代。保留这些函数仅为 legacy 代码兼容。
 */

/** 必须存在的元素；缺失即视为模板与脚本不同步，直接抛错而不是静默降级
 * @deprecated 请在 React 组件中使用 useRef 替代 */
export function $(sel: string): HTMLElement {
 const el = document.querySelector(sel);
 if (!el) throw new Error(`找不到元素: ${sel}`);
 return el as HTMLElement;
}

/** @deprecated 请在 React 组件中使用 ref + children 遍历替代 */
export function $$<T extends HTMLElement = HTMLElement>(
 sel: string,
 root: ParentNode = document,
): T[] {
 return [...root.querySelectorAll<T>(sel)];
}

export function esc(s: unknown): string {
 return String(s == null ? "" : s)
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#39;");
}

/** @deprecated 请使用 JSX 替代 */
export function el<K extends keyof HTMLElementTagNameMap>(
 tag: K,
 className?: string,
 html?: string,
): HTMLElementTagNameMap[K] {
 const node = document.createElement(tag);
 if (className) node.className = className;
 if (html != null) node.innerHTML = html;
 return node;
}

/** macOS 显示 ⌘，其他平台显示 Ctrl */
export const MOD = /Mac|iPod|iPhone|iPad/.test(navigator.platform)
 ? "⌘"
 : "Ctrl";


export const IS_MAC = /Mac|iPod|iPhone|iPad/.test(navigator.platform);

/**
 * 平台主修饰键。刻意**不**在 mac 上把 Ctrl 也算进来：
 * macOS 的 Ctrl+K（删到行尾）/ Ctrl+A（行首）/ Ctrl+F（右移一字）是系统级的文本编辑键，
 * 一并吞掉会让所有输入框都不像原生输入框。
 */
export function isModKey(e: KeyboardEvent): boolean {
 return IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** 停手多久之后才做「重新索引」这类重活（毫秒） */
export const REINDEX_IDLE_MS = 15_000;

/**
 * 在浏览器空闲片刻里跑一段重活；没有 requestIdleCallback（Safari 旧版）时退回 setTimeout(0)。
 * 用来把整篇序列化这类同步大活挪出用户打字的那几帧。
 */
export function whenIdle(fn: () => void): void {
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (typeof ric === 'function') ric(fn, { timeout: 4000 });
  else setTimeout(fn, 0);
}
