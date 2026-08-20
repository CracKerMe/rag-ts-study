import { useCallback, useEffect, useState } from 'react';

const THEME_KEY = 'agent-editor:theme';
export type ThemePref = 'light' | 'dark' | 'system';

function readStored(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

function apply(pref: ThemePref): void {
  if (pref === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', pref);

  const isDark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', isDark);
}

/** 主题偏好：浅色 / 深色 / 跟随系统，写入 <html data-theme> 与 .dark class，供 styles.css 的 CSS 变量分支及 shadcn 的 dark: 变体读取。 */
export function useTheme(): { theme: ThemePref; cycle: () => void } {
  const [theme, setThemeState] = useState<ThemePref>(() => readStored());

  useEffect(() => {
    apply(theme);
    if (theme !== 'system') return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => apply(theme);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [theme]);

  const cycle = useCallback(() => {
    setThemeState((prev) => {
      const next: ThemePref = prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system';
      try {
        if (next === 'system') localStorage.removeItem(THEME_KEY);
        else localStorage.setItem(THEME_KEY, next);
      } catch {
        /* 隐私模式下写不了 localStorage，不影响本次会话 */
      }
      return next;
    });
  }, []);

  return { theme, cycle };
}
