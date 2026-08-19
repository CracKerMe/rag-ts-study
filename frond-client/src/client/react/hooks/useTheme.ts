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
}

/** 主题偏好：浅色 / 深色 / 跟随系统，写入 <html data-theme>，供 styles.css 的 CSS 变量分支读取。 */
export function useTheme(): { theme: ThemePref; cycle: () => void } {
  const [theme, setThemeState] = useState<ThemePref>(() => readStored());

  useEffect(() => {
    apply(theme);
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
