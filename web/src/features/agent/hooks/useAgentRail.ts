import { useCallback, useState } from 'react';
import { useRailWidth } from '@/features/agent/hooks/useRailWidth';

/**
 * Agent 侧栏的开合与宽度。
 * 窄屏（≤900px）默认收起：小屏上正文和侧栏挤在一起谁都读不了。
 */
export function useAgentRail(onResize: () => void): {
  open: boolean;
  toggle: () => void;
  handleRef: ReturnType<typeof useRailWidth>['handleRef'];
} {
  const [open, setOpen] = useState(() => !window.matchMedia('(max-width: 900px)').matches);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  const { handleRef } = useRailWidth(onResize);
  return { open, toggle, handleRef };
}
