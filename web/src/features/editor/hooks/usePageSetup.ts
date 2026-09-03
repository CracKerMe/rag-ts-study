import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_PAGE_SETUP,
  buildPageSetupCss,
  buildPrintCss,
  resolvePage,
  type PageSetup,
} from '@/features/editor/lib/page-setup';
import { loadPageSetup, savePageSetup } from '@/features/editor/lib/page-setup-storage';

const STYLE_ID = 'ed-page-setup-style';

/**
 * 页面设置的宿主：持有配置、按项目持久化，并把编译出的 CSS 注入到一个全局 <style> 里。
 *
 * 走 <style> 而不是内联 style，是因为标题/列表/段落都是编辑器动态产出的节点，
 * 只有选择器够得着；而纸张几何（宽高、页边距）仍以 CSS 变量形式挂在 .ed-paper 上，
 * 好让静态样式表里的投影、参考线等规则直接引用。
 */
export function usePageSetup(projectId: string) {
  const [setup, setSetupState] = useState<PageSetup>(() => loadPageSetup(projectId));
  const [open, setOpen] = useState(false);
  // 首次挂载不该把默认值回写覆盖掉刚读出来的存量配置
  const loadedFor = useRef(projectId);

  useEffect(() => {
    setSetupState(loadPageSetup(projectId));
    loadedFor.current = projectId;
  }, [projectId]);

  const css = useMemo(
    () => `${buildPageSetupCss(setup)}\n@media print {\n${buildPrintCss(setup)}\n}`,
    [setup],
  );

  useEffect(() => {
    let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
    if (!el) {
      el = document.createElement('style');
      el.id = STYLE_ID;
      document.head.appendChild(el);
    }
    el.textContent = css;
  }, [css]);

  useEffect(
    () => () => {
      document.getElementById(STYLE_ID)?.remove();
    },
    [],
  );

  const setSetup = useCallback(
    (next: PageSetup) => {
      setSetupState(next);
      savePageSetup(projectId, next);
    },
    [projectId],
  );

  const reset = useCallback(() => {
    setSetup(structuredClone(DEFAULT_PAGE_SETUP));
  }, [setSetup]);

  /** 纸张容器要用到的 CSS 变量与 data 属性，直接摊到 .ed-paper 上 */
  const paperProps = useMemo(() => {
    const r = resolvePage(setup.page);
    return {
      style: {
        '--ed-page-w': `${r.widthMm}mm`,
        '--ed-page-h': `${r.heightMm}mm`,
        '--ed-page-mt': `${r.margins.top}mm`,
        '--ed-page-mr': `${r.margins.right}mm`,
        '--ed-page-mb': `${r.margins.bottom}mm`,
        '--ed-page-ml': `${r.margins.left}mm`,
        '--ed-page-content-h': `${r.contentHeightMm}mm`,
        '--ed-page-header': `${setup.page.headerMm}mm`,
        '--ed-page-footer': `${setup.page.footerMm}mm`,
        ...(setup.page.paperColor ? { '--ed-paper-bg': setup.page.paperColor } : {}),
      } as React.CSSProperties,
      'data-paper-view': setup.layout.paperView ? 'on' : 'off',
      'data-margin-guides': setup.layout.marginGuides ? 'on' : 'off',
      'data-page-guides': setup.layout.pageBreakGuides ? 'on' : 'off',
    };
  }, [setup]);

  return { setup, setSetup, reset, open, setOpen, css, paperProps };
}

export type PageSetupController = ReturnType<typeof usePageSetup>;
