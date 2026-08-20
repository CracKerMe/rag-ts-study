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

export function isModKey(e: KeyboardEvent): boolean {
 return e.metaKey || e.ctrlKey;
}
