import { useEffect, useState } from 'react';
import { resolvePage, type PageSetup } from '@/features/editor/lib/page-setup';

const PX_PER_MM = 96 / 25.4;

/**
 * 估算这篇正文一共有多少页，供页眉页脚的 {pages} 字段使用。
 *
 * 编辑器是连续流，没有真正的分页，所以只能量：正文实际渲染高度 ÷ 版心高度。
 * 这和「分页参考线」用的是同一套口径——两处给出的页数必须一致，
 * 否则参考线画了 5 道、页脚却写「共 4 页」，用户只会觉得两个都不可信。
 *
 * 不精确的地方也说清楚：标题的「段前分页」、表格不可断行等真实断页因素都没算进去。
 */
export function usePageEstimate(editorRef: React.RefObject<HTMLElement | null>, revision: number, setup: PageSetup): number {
  const [pages, setPages] = useState(1);

  useEffect(() => {
    // 每次按键都量一次 scrollHeight 会强制同步布局；停手 250ms 再量，页数本来也不需要实时
    const timer = setTimeout(() => {
      const el = editorRef.current;
      if (!el) return;
      const pageHeightPx = resolvePage(setup.page).contentHeightMm * PX_PER_MM;
      if (pageHeightPx <= 0) return;
      setPages(Math.max(1, Math.ceil(el.scrollHeight / pageHeightPx)));
    }, 250);
    return () => clearTimeout(timer);
  }, [editorRef, revision, setup]);

  return pages;
}
